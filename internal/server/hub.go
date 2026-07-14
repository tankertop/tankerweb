package server

import (
	"context"
	"encoding/json"
	"log"
	"sync"
	"time"

	"github.com/tankertop/tankerweb/internal/cluster"
)

// hub owns the single poll loop and fans each frame out to every connected
// browser. The cluster is polled once per interval no matter how many tabs are
// open — twenty people watching a dashboard must not mean twenty times the load
// on the API server.
type hub struct {
	client    *cluster.Client
	namespace string
	interval  time.Duration
	hist      *history

	mu     sync.RWMutex
	latest []byte // the most recent frame, JSON-encoded
	subs   map[chan []byte]struct{}
}

func newHub(c *cluster.Client, namespace string, interval time.Duration) *hub {
	return &hub{
		client:    c,
		namespace: namespace,
		interval:  interval,
		hist:      newHistory(),
		subs:      map[chan []byte]struct{}{},
	}
}

// run polls until the context is cancelled.
func (h *hub) run(ctx context.Context) {
	h.tick(ctx)
	t := time.NewTicker(h.interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			h.tick(ctx)
		}
	}
}

func (h *hub) tick(ctx context.Context) {
	// Bound a single collection so a wedged API server cannot stall the loop
	// forever; the next tick will try again.
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	snap := h.client.Collect(cctx, h.namespace)
	cancel()

	frame := buildFrame(snap, h.client.IsDocker(), h.hist)
	h.hist.gc()

	b, err := json.Marshal(frame)
	if err != nil {
		log.Printf("encode frame: %v", err)
		return
	}

	h.mu.Lock()
	h.latest = b
	for ch := range h.subs {
		// Never block the poll loop on a slow reader. A browser that cannot keep
		// up simply misses a frame — the next one carries the full state anyway,
		// since every frame is a complete snapshot rather than a delta.
		select {
		case ch <- b:
		default:
		}
	}
	h.mu.Unlock()
}

// subscribe returns a channel of frames plus a function to release it. The
// buffer of 1 is what makes the non-blocking send above safe.
func (h *hub) subscribe() (<-chan []byte, func()) {
	ch := make(chan []byte, 1)
	h.mu.Lock()
	h.subs[ch] = struct{}{}
	last := h.latest
	h.mu.Unlock()

	// Hand the new subscriber the current frame immediately, so a browser that
	// connects mid-interval paints at once instead of staring at an empty page
	// for up to `interval`.
	if last != nil {
		ch <- last
	}

	return ch, func() {
		h.mu.Lock()
		delete(h.subs, ch)
		h.mu.Unlock()
	}
}
