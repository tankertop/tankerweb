package server

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/tankertop/tankerweb/internal/cluster"
)

//go:embed all:web
var webFS embed.FS

// Options configures the server.
type Options struct {
	Addr      string
	Namespace string
	Interval  time.Duration
	Demo      bool
	Version   string
}

// Server serves the dashboard and the read-only inspection API.
//
// Everything here is read-only by design: this process can be pointed at a
// production cluster and left running on a screen, and the worst a browser can
// do is look. Mutating verbs (delete, restart, scale, exec) live in
// internal/cluster and are deliberately not routed.
type Server struct {
	opts Options
	c    *cluster.Client
	hub  *hub
	mux  *http.ServeMux
}

func New(c *cluster.Client, opts Options) *Server {
	s := &Server{opts: opts, c: c, hub: newHub(c, opts.Namespace, opts.Interval)}
	s.routes()
	return s
}

// Run starts the poll loop and blocks serving HTTP.
func (s *Server) Run(ctx context.Context) error {
	go s.hub.run(ctx)

	srv := &http.Server{
		Addr:    s.opts.Addr,
		Handler: s.mux,
		// The SSE stream and log follows are long-lived, so there is no write
		// timeout; the read side is still bounded.
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		srv.Shutdown(sctx)
	}()

	err := srv.ListenAndServe()
	if err == http.ErrServerClosed {
		return nil
	}
	return err
}

func (s *Server) routes() {
	m := http.NewServeMux()

	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		panic(err)
	}
	m.Handle("GET /", http.FileServer(http.FS(sub)))

	m.HandleFunc("GET /api/meta", s.handleMeta)
	m.HandleFunc("GET /api/stream", s.handleStream)
	m.HandleFunc("GET /api/logs", s.handleLogs)
	m.HandleFunc("GET /api/yaml", s.handleYAML)
	m.HandleFunc("GET /api/events", s.handlePodEvents)
	m.HandleFunc("GET /api/env", s.handleEnv)
	m.HandleFunc("GET /api/fs", s.handleFS)
	m.HandleFunc("GET /api/file", s.handleFile)

	s.mux = m
}

func (s *Server) handleMeta(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]any{
		"context":    s.c.Context,
		"docker":     s.c.IsDocker(),
		"demo":       s.opts.Demo,
		"namespace":  s.opts.Namespace,
		"intervalMs": s.opts.Interval.Milliseconds(),
		"version":    s.opts.Version,
		"readOnly":   true,
	})
}

// handleStream is the live feed: one Server-Sent Event per poll, each carrying a
// complete frame. SSE rather than a WebSocket because the traffic is entirely
// one-way, it needs no dependency, and the browser reconnects on its own.
func (s *Server) handleStream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache")
	h.Set("Connection", "keep-alive")
	h.Set("X-Accel-Buffering", "no") // don't let a reverse proxy buffer the stream
	w.WriteHeader(http.StatusOK)

	frames, release := s.hub.subscribe()
	defer release()

	// A comment line every 25s keeps idle proxies from reaping the connection.
	keepalive := time.NewTicker(25 * time.Second)
	defer keepalive.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-keepalive.C:
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		case b := <-frames:
			// SSE frames are line-delimited, and our JSON has no raw newlines,
			// so a single data: line is safe.
			fmt.Fprintf(w, "data: %s\n\n", b)
			flusher.Flush()
		}
	}
}

func (s *Server) handleLogs(w http.ResponseWriter, r *http.Request) {
	ns, pod, ok := podParams(w, r)
	if !ok {
		return
	}
	container := r.URL.Query().Get("container")
	previous := r.URL.Query().Get("previous") == "1"
	tail := int64(1000)
	if v := r.URL.Query().Get("tail"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 && n <= 5000 {
			tail = n
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	out, err := s.c.Logs(ctx, ns, pod, container, tail, previous)
	if err != nil {
		// A "previous" fetch legitimately fails when the container has never
		// restarted; say so rather than surfacing a raw API error.
		if previous {
			writeJSON(w, map[string]any{"text": "", "err": "no previous container — this one has not restarted yet"})
			return
		}
		writeJSON(w, map[string]any{"text": "", "err": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"text": sanitize(out)})
}

func (s *Server) handleYAML(w http.ResponseWriter, r *http.Request) {
	ns, pod, ok := podParams(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	out, err := s.c.PodYAML(ctx, ns, pod)
	if err != nil {
		writeJSON(w, map[string]any{"text": "", "err": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"text": sanitize(out)})
}

func (s *Server) handlePodEvents(w http.ResponseWriter, r *http.Request) {
	ns, pod, ok := podParams(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	lines, err := s.c.PodEvents(ctx, ns, pod)
	if err != nil {
		writeJSON(w, map[string]any{"lines": []string{}, "err": err.Error()})
		return
	}
	out := make([]string, 0, len(lines))
	for _, l := range lines {
		out = append(out, sanitize(l))
	}
	writeJSON(w, map[string]any{"lines": out})
}

// handleEnv returns the environment as the process actually sees it, by running
// `env` inside the container. This is the half of the env pane that the pod spec
// cannot tell you: kubelet-injected service links and whatever the image's own
// Dockerfile set. It needs a shell, so it fails on distroless — the browser
// falls back to the declared list, which is already in the frame.
func (s *Server) handleEnv(w http.ResponseWriter, r *http.Request) {
	ns, pod, ok := podParams(w, r)
	if !ok {
		return
	}
	container := r.URL.Query().Get("container")
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	out, err := s.c.RuntimeEnv(ctx, ns, pod, container)
	if err != nil {
		writeJSON(w, map[string]any{
			"vars": []any{},
			"err":  "could not read the runtime environment (no shell in the image?) — the declared list still applies",
		})
		return
	}
	type kv struct {
		Name  string `json:"name"`
		Value string `json:"value"`
	}
	vars := []kv{}
	for _, line := range strings.Split(sanitize(out), "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" {
			continue
		}
		i := strings.Index(line, "=")
		if i <= 0 {
			continue
		}
		vars = append(vars, kv{Name: line[:i], Value: line[i+1:]})
	}
	sort.Slice(vars, func(i, j int) bool { return vars[i].Name < vars[j].Name })
	writeJSON(w, map[string]any{"vars": vars})
}

// handleFS lists a directory inside a container. `ls -Ap` marks directories with
// a trailing slash and is available on busybox, so it works on Alpine images too.
func (s *Server) handleFS(w http.ResponseWriter, r *http.Request) {
	ns, pod, ok := podParams(w, r)
	if !ok {
		return
	}
	container := r.URL.Query().Get("container")
	dir := r.URL.Query().Get("path")
	if dir == "" {
		dir = "/"
	}
	dir = path.Clean("/" + strings.TrimPrefix(dir, "/"))

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	out, err := s.c.Exec(ctx, ns, pod, container,
		[]string{"sh", "-c", `cd -- "$1" 2>/dev/null && ls -Ap 2>/dev/null`, "_", dir})
	if err != nil {
		writeJSON(w, map[string]any{"path": dir, "entries": []any{}, "err": "cannot list " + dir + " (no shell in the image, or permission denied)"})
		return
	}

	type entry struct {
		Name string `json:"name"`
		Dir  bool   `json:"dir"`
	}
	entries := []entry{}
	for _, line := range strings.Split(sanitize(out), "\n") {
		name := strings.TrimSpace(line)
		if name == "" {
			continue
		}
		isDir := strings.HasSuffix(name, "/")
		entries = append(entries, entry{Name: strings.TrimSuffix(name, "/"), Dir: isDir})
	}
	// Directories first, then names — the ordering the file browser used.
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].Dir != entries[j].Dir {
			return entries[i].Dir
		}
		return entries[i].Name < entries[j].Name
	})
	writeJSON(w, map[string]any{"path": dir, "entries": entries})
}

// maxFileBytes caps an in-browser file preview. The TUI used 64 KiB; a hostile
// container can expose a FIFO or a /dev node that streams forever, so the cap is
// on bytes actually read, not on any size the container reports.
const maxFileBytes = 256 << 10

func (s *Server) handleFile(w http.ResponseWriter, r *http.Request) {
	ns, pod, ok := podParams(w, r)
	if !ok {
		return
	}
	container := r.URL.Query().Get("container")
	p := r.URL.Query().Get("path")
	if p == "" {
		http.Error(w, "path is required", http.StatusBadRequest)
		return
	}
	p = path.Clean("/" + strings.TrimPrefix(p, "/"))

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	lim := strconv.Itoa(maxFileBytes)
	out, err := s.c.Exec(ctx, ns, pod, container,
		[]string{"sh", "-c", `head -c "$1" -- "$2" 2>/dev/null || head -c "$1" "$2"`, "_", lim, p})
	if err != nil {
		writeJSON(w, map[string]any{"path": p, "text": "", "err": err.Error()})
		return
	}
	// Binary files are useless as text and would spray replacement characters
	// across the pane. Say what it is instead of pretending.
	if isBinary(out) {
		writeJSON(w, map[string]any{
			"path": p, "text": "", "binary": true, "bytes": len(out),
			"err": "binary file (" + humanBytes(int64(len(out))) + " read) — not shown as text",
		})
		return
	}
	writeJSON(w, map[string]any{
		"path": p, "text": sanitize(out), "truncated": len(out) >= maxFileBytes,
	})
}

// isBinary uses the heuristic the TUI used: a NUL byte in the first 8000 bytes.
func isBinary(s string) bool {
	n := min(len(s), 8000)
	for i := 0; i < n; i++ {
		if s[i] == 0 {
			return true
		}
	}
	return false
}

func humanBytes(b int64) string {
	const unit = 1024
	if b < unit {
		return strconv.FormatInt(b, 10) + "B"
	}
	div, exp := int64(unit), 0
	for n := b / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f%c", float64(b)/float64(div), "KMGTPE"[exp])
}

// podParams pulls and validates ns/pod. A name is used to build an exec command,
// so it must not be able to carry anything but a Kubernetes object name.
func podParams(w http.ResponseWriter, r *http.Request) (ns, pod string, ok bool) {
	ns = r.URL.Query().Get("ns")
	pod = r.URL.Query().Get("pod")
	if pod == "" {
		http.Error(w, "pod is required", http.StatusBadRequest)
		return "", "", false
	}
	if !validName(ns) || !validName(pod) {
		http.Error(w, "invalid ns or pod", http.StatusBadRequest)
		return "", "", false
	}
	return ns, pod, true
}

// validName allows the DNS-subdomain character set Kubernetes object names use
// (plus the empty string for a cluster-scoped namespace filter). Docker mode
// keys pods by container name, which also fits.
func validName(s string) bool {
	if s == "" {
		return true
	}
	if len(s) > 253 {
		return false
	}
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z',
			r >= 'A' && r <= 'Z',
			r >= '0' && r <= '9',
			r == '-' || r == '.' || r == '_':
		default:
			return false
		}
	}
	return true
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	// The API is same-origin only; nothing here should ever be embedded or
	// sniffed as another type.
	w.Header().Set("X-Content-Type-Options", "nosniff")
	json.NewEncoder(w).Encode(v)
}
