package admin

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Parumezatizu/gatekeep/internal/types"
)

const (
	wsWriteWait      = 5 * time.Second
	wsPongWait       = 60 * time.Second
	wsPingPeriod     = 25 * time.Second
	wsMaxMessageSize = 8192
	wsClientBufSize  = 128
	wsMaxClients     = 128
)

var adminWSUpgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 4096,
	CheckOrigin: func(r *http.Request) bool {
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if origin == "" {
			// Non-browser CLI / local Go test dialers without Origin header
			return true
		}
		u, err := url.Parse(origin)
		if err != nil {
			return false
		}
		return strings.EqualFold(u.Host, r.Host)
	},
}

// WebSocketHub manages real-time Admin Console WebSocket subscribers on /admin/ws/events
// and implements types.EventBroadcaster without ever blocking proxy traffic.
type WebSocketHub struct {
	mu      sync.RWMutex
	clients map[*wsClient]struct{}
	closed  bool
}

type wsClient struct {
	hub       *WebSocketHub
	conn      *websocket.Conn
	send      chan []byte
	done      chan struct{}
	closeOnce sync.Once
}

// NewWebSocketHub initializes a thread-safe real-time event broadcaster hub.
func NewWebSocketHub() *WebSocketHub {
	return &WebSocketHub{
		clients: make(map[*wsClient]struct{}),
	}
}

// BroadcastAudit serializes an AuditEvent frame once and enqueues it non-blockingly to all connected clients.
func (h *WebSocketHub) BroadcastAudit(ev types.AuditEvent) {
	if ev.DLPFindings == nil {
		ev.DLPFindings = []types.DLPFinding{}
	}
	payload, err := json.Marshal(map[string]any{
		"type":  "audit_event",
		"event": ev,
	})
	if err != nil {
		return
	}
	h.broadcastRaw(payload)
}

func (h *WebSocketHub) broadcastRaw(payload []byte) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.closed {
		return
	}
	for client := range h.clients {
		select {
		case client.send <- payload:
		default:
			// Slow WebSocket subscriber: drop frame rather than stalling proxy request goroutines.
		}
	}
}

// ClientCount returns the number of active WebSocket subscribers.
func (h *WebSocketHub) ClientCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients)
}

// Close disconnects all active WebSocket clients cleanly.
func (h *WebSocketHub) Close() {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return
	}
	h.closed = true
	active := make([]*wsClient, 0, len(h.clients))
	for c := range h.clients {
		active = append(active, c)
	}
	h.clients = make(map[*wsClient]struct{})
	h.mu.Unlock()

	for _, c := range active {
		c.shutdown()
	}
}

// ServeWS upgrades an HTTP connection to a live /admin/ws/events WebSocket stream.
func (h *WebSocketHub) ServeWS(w http.ResponseWriter, r *http.Request) {
	h.mu.RLock()
	tooMany := h.closed || len(h.clients) >= wsMaxClients
	h.mu.RUnlock()
	if tooMany {
		http.Error(w, "websocket subscriber limit reached", http.StatusServiceUnavailable)
		return
	}

	conn, err := adminWSUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}

	client := &wsClient{
		hub:  h,
		conn: conn,
		send: make(chan []byte, wsClientBufSize),
		done: make(chan struct{}),
	}

	h.mu.Lock()
	if h.closed || len(h.clients) >= wsMaxClients {
		h.mu.Unlock()
		_ = conn.Close()
		return
	}
	h.clients[client] = struct{}{}
	h.mu.Unlock()

	go client.writePump()
	go client.readPump()
}

func (c *wsClient) shutdown() {
	c.closeOnce.Do(func() {
		close(c.done)
		c.hub.mu.Lock()
		delete(c.hub.clients, c)
		c.hub.mu.Unlock()
		_ = c.conn.Close()
	})
}

func (c *wsClient) readPump() {
	defer c.shutdown()
	c.conn.SetReadLimit(wsMaxMessageSize)
	_ = c.conn.SetReadDeadline(time.Now().Add(wsPongWait))
	c.conn.SetPongHandler(func(string) error {
		_ = c.conn.SetReadDeadline(time.Now().Add(wsPongWait))
		return nil
	})
	for {
		if _, _, err := c.conn.ReadMessage(); err != nil {
			return
		}
	}
}

func (c *wsClient) writePump() {
	ticker := time.NewTicker(wsPingPeriod)
	defer func() {
		ticker.Stop()
		c.shutdown()
	}()

	for {
		select {
		case <-c.done:
			return
		case msg := <-c.send:
			_ = c.conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if err := c.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
				return
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}
