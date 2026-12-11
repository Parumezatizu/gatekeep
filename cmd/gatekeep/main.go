package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/gatekeep-oss/gatekeep/internal/admin"
	"github.com/gatekeep-oss/gatekeep/internal/auth"
	"github.com/gatekeep-oss/gatekeep/internal/breaker"
	"github.com/gatekeep-oss/gatekeep/internal/config"
	"github.com/gatekeep-oss/gatekeep/internal/dlp"
	"github.com/gatekeep-oss/gatekeep/internal/mockupstream"
	"github.com/gatekeep-oss/gatekeep/internal/proxy"
	"github.com/gatekeep-oss/gatekeep/internal/quota"
	"github.com/gatekeep-oss/gatekeep/internal/rbac"
	"github.com/gatekeep-oss/gatekeep/internal/store"
)

// Version can be overridden at build time via -ldflags="-X main.Version=x.y.z".
var Version = "1.0.0"

func main() {
	configPath := flag.String("config", "gatekeep.yaml", "Path to GateKeep YAML configuration file")
	proxyListenOverride := flag.String("proxy-listen", "", "Optional override for proxy listen address (default from config)")
	adminListenOverride := flag.String("admin-listen", "", "Optional override for admin listen address (default from config)")
	withMockUpstream := flag.Bool("with-mock-upstream", false, "Start embedded mock upstream server (:8112) in-process")
	mockListenAddr := flag.String("mock-listen", "0.0.0.0:8112", "Listen address for embedded mock upstream when -with-mock-upstream is enabled")
	flag.Parse()

	cfgMgr, err := config.LoadFromFile(*configPath)
	if err != nil {
		log.Fatalf("[gatekeep] failed to load config %q: %v", *configPath, err)
	}
	cfg := cfgMgr.Get()

	proxyAddr := cfg.Server.ProxyListen
	if strings.TrimSpace(*proxyListenOverride) != "" {
		proxyAddr = strings.TrimSpace(*proxyListenOverride)
	}
	adminAddr := cfg.Server.AdminListen
	if strings.TrimSpace(*adminListenOverride) != "" {
		adminAddr = strings.TrimSpace(*adminListenOverride)
	}

	if dbDir := filepath.Dir(cfg.Storage.SQLitePath); dbDir != "" && dbDir != "." && cfg.Storage.SQLitePath != ":memory:" {
		if err := os.MkdirAll(dbDir, 0o750); err != nil {
			log.Fatalf("[gatekeep] failed to create SQLite directory %q: %v", dbDir, err)
		}
	}

	st, err := store.Open(cfg.Storage.SQLitePath)
	if err != nil {
		log.Fatalf("[gatekeep] failed to open SQLite store %q: %v", cfg.Storage.SQLitePath, err)
	}
	defer func() {
		if err := st.Close(); err != nil {
			log.Printf("[gatekeep] store close error: %v", err)
		}
	}()

	bootCtx, bootCancel := context.WithTimeout(context.Background(), 15*time.Second)
	if err := store.BootstrapFromConfig(bootCtx, st, cfg); err != nil {
		bootCancel()
		log.Fatalf("[gatekeep] failed to bootstrap SQLite from config: %v", err)
	}
	bootCancel()

	cfgMgr.OnReload(func(updated *config.Config) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := store.BootstrapFromConfig(ctx, st, updated); err != nil {
			log.Printf("[gatekeep] warning: config reload DB sync error: %v", err)
		}
	})

	authEng := auth.NewEngine(cfgMgr, st)
	rbacEng := rbac.NewEngine(cfgMgr)
	dlpEng := dlp.NewEngine(cfgMgr)
	breakerEng := breaker.NewEngine(cfgMgr)
	quotaEng := quota.NewEngine(cfgMgr, st)

	hub := admin.NewWebSocketHub()
	adminHandler := admin.NewServer(admin.Deps{
		Config:        cfgMgr,
		Store:         st,
		Auth:          authEng,
		Breaker:       breakerEng,
		Hub:           hub,
		ProxyLocalURL: deriveLocalLoopbackURL(proxyAddr),
		Version:       Version,
	})
	defer adminHandler.Close()

	proxyHandler := proxy.NewHandler(proxy.Deps{
		Config:      cfgMgr,
		Store:       st,
		Auth:        authEng,
		RBAC:        rbacEng,
		DLP:         dlpEng,
		Breaker:     breakerEng,
		Quota:       quotaEng,
		Broadcaster: hub,
	})

	readTimeout := time.Duration(cfg.Server.ReadTimeoutSeconds) * time.Second
	if readTimeout <= 0 {
		readTimeout = 60 * time.Second
	}

	errCh := make(chan error, 3)

	var mockSrv *http.Server
	if *withMockUpstream {
		mockSrv = &http.Server{
			Addr:              *mockListenAddr,
			Handler:           mockupstream.NewHandler(),
			ReadHeaderTimeout: 10 * time.Second,
			ReadTimeout:       60 * time.Second,
			WriteTimeout:      300 * time.Second,
			IdleTimeout:       120 * time.Second,
		}
		go func() {
			log.Printf("[gatekeep] embedded mock upstream listening on http://%s", *mockListenAddr)
			if err := mockSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				errCh <- fmt.Errorf("mock upstream (%s): %w", *mockListenAddr, err)
			}
		}()
	}

	if !cfg.Auth.AdminConsoleRequireLogin {
		log.Printf("[gatekeep] SECURITY NOTICE: auth.admin_console_require_login=false (quickstart mode); set true and set GATEKEEP_JWT_SECRET before public internet exposure")
	}

	proxySrv := &http.Server{
		Addr:              proxyAddr,
		Handler:           proxyHandler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       readTimeout,
		WriteTimeout:      0, // Per-request upstream context timeouts apply; 0 preserves long-lived SSE & WebSocket tunnels
		IdleTimeout:       120 * time.Second,
	}
	go func() {
		log.Printf("[gatekeep] reverse proxy ingress listening on http://%s", proxyAddr)
		if err := proxySrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- fmt.Errorf("proxy server (%s): %w", proxyAddr, err)
		}
	}()

	adminSrv := &http.Server{
		Addr:              adminAddr,
		Handler:           adminHandler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      0, // Per-frame wsWriteWait applies on /admin/ws/events
		IdleTimeout:       120 * time.Second,
	}
	go func() {
		log.Printf("[gatekeep] admin console & management API listening on http://%s", adminAddr)
		if err := adminSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- fmt.Errorf("admin server (%s): %w", adminAddr, err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		log.Printf("[gatekeep] received signal %v, initiating graceful shutdown...", sig)
	case fatalErr := <-errCh:
		log.Printf("[gatekeep] server startup/runtime error: %v", fatalErr)
	}

	adminHandler.Close()

	shutCtx, shutCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutCancel()

	if err := proxySrv.Shutdown(shutCtx); err != nil {
		log.Printf("[gatekeep] proxy server shutdown error: %v", err)
	}
	if err := adminSrv.Shutdown(shutCtx); err != nil {
		log.Printf("[gatekeep] admin server shutdown error: %v", err)
	}
	if mockSrv != nil {
		if err := mockSrv.Shutdown(shutCtx); err != nil {
			log.Printf("[gatekeep] mock upstream shutdown error: %v", err)
		}
	}
	log.Printf("[gatekeep] shutdown complete")
}

func deriveLocalLoopbackURL(listenAddr string) string {
	addr := strings.TrimSpace(listenAddr)
	if addr == "" {
		return "http://127.0.0.1:8110"
	}
	if strings.HasPrefix(addr, "http://") || strings.HasPrefix(addr, "https://") {
		return strings.TrimRight(addr, "/")
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		if strings.HasPrefix(addr, ":") {
			return "http://127.0.0.1" + addr
		}
		return "http://" + addr
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port)
}
