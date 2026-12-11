package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gatekeep-oss/gatekeep/internal/mockupstream"
)

func main() {
	listenAddr := flag.String("listen", "0.0.0.0:8112", "Address for mock upstream server to listen on")
	flag.Parse()

	srv := &http.Server{
		Addr:              *listenAddr,
		Handler:           mockupstream.NewHandler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      300 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("[gatekeep-mock-upstream] listening on http://%s", *listenAddr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		log.Printf("[gatekeep-mock-upstream] received signal %v, shutting down...", sig)
	case err := <-errCh:
		log.Fatalf("[gatekeep-mock-upstream] fatal listen error: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		log.Printf("[gatekeep-mock-upstream] shutdown error: %v", err)
	}
}
