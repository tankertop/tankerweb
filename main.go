// tankerweb serves tankertop's cluster view in a browser.
//
// It is the same data layer — the whole of internal/cluster is tankertop's,
// unchanged — with the terminal swapped for a web front end. That means --demo,
// --ssh and --docker all behave exactly as they do there: a synthetic cluster
// with no kubeconfig, a remote cluster tunnelled over ssh with nothing installed
// on the node, or a plain container host.
//
// Unlike tankertop, it is read-only. tankertop can delete, restart, scale and
// exec; a URL that anyone on your network can open should not, so the mutating
// half of internal/cluster is simply never routed.
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	"k8s.io/klog/v2"

	"github.com/tankertop/tankerweb/internal/cluster"
	"github.com/tankertop/tankerweb/internal/server"
)

var version = "dev"

// repeatable collects a flag given more than once, e.g. --ssh-opt -J --ssh-opt bastion.
type repeatable []string

func (r *repeatable) String() string     { return strings.Join(*r, " ") }
func (r *repeatable) Set(v string) error { *r = append(*r, v); return nil }

// main defers to run so that client.Close() — which tears down the ssh tunnel —
// always executes, even on a signal.
func main() { os.Exit(run()) }

func run() int {
	var sshOpts repeatable

	addr := flag.String("addr", "127.0.0.1:8080", "address to listen on")
	open := flag.Bool("open", false, "open the dashboard in a browser once it is up")
	kubeconfig := flag.String("kubeconfig", "", "path to kubeconfig (default $KUBECONFIG or ~/.kube/config)")
	namespace := flag.String("namespace", "", "limit to one namespace (default: all)")
	interval := flag.Duration("interval", 2*time.Second, "how often to poll the cluster")
	demo := flag.Bool("demo", false, "serve a synthetic cluster — no kubeconfig needed")
	sshTarget := flag.String("ssh", "", "monitor [user@]host over an ssh tunnel; installs nothing there")
	flag.Var(&sshOpts, "ssh-opt", "extra argument passed to ssh (repeatable), e.g. -J bastion")
	sshKubeconfigCmd := flag.String("ssh-kubeconfig-cmd", "", "command run on the ssh host to print a kubeconfig")
	dockerMode := flag.Bool("docker", false, "monitor a container engine instead of Kubernetes")
	dockerBin := flag.String("docker-bin", "docker", "container CLI for --docker: docker/podman/nerdctl")
	kubectlCmd := flag.String("kubectl", "", "kubectl invocation on the cluster host (auto-detected)")
	showVersion := flag.Bool("version", false, "print the version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println("tankerweb", version)
		return 0
	}

	// client-go logs through klog, which would scribble over our own output.
	klog.SetLogger(logr())
	klog.LogToStderr(false)
	klog.SetOutput(io.Discard)

	var (
		client *cluster.Client
		err    error
	)
	switch {
	case *demo:
		client = cluster.NewDemo()
	case *dockerMode:
		client, err = cluster.NewDocker(*dockerBin, *sshTarget, sshOpts)
	case *sshTarget != "":
		// The tunnel is built before we serve, so ssh's own passphrase and 2FA
		// prompts reach the terminal normally.
		client, err = cluster.NewSSH(*sshTarget, sshOpts, *sshKubeconfigCmd, *kubectlCmd)
	default:
		client, err = cluster.New(*kubeconfig, *kubectlCmd)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "tankerweb: %v\n\n", err)
		fmt.Fprintf(os.Stderr, "No cluster? Try:  tankerweb --demo\n")
		return 1
	}
	defer client.Close()

	ctx, stop := signal.NotifyContext(context.Background(),
		os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()

	srv := server.New(client, server.Options{
		Addr:      *addr,
		Namespace: *namespace,
		Interval:  *interval,
		Demo:      *demo,
		Version:   version,
	})

	url := "http://" + browserAddr(*addr)
	fmt.Printf("tankerweb %s — context %q\n", version, client.Context)
	if *demo {
		fmt.Println("serving a synthetic cluster (--demo)")
	}
	fmt.Printf("listening on %s\n", url)
	if strings.HasPrefix(*addr, "0.0.0.0") || strings.HasPrefix(*addr, ":") {
		// Be explicit rather than quietly exposing a cluster's internals: the
		// server has no authentication of its own, by design.
		fmt.Fprintf(os.Stderr, "\nwarning: %s is reachable from the network, and tankerweb has no\n"+
			"authentication — anyone who can reach this port can read your cluster's\n"+
			"pods, logs and environment. Put it behind a proxy that authenticates,\n"+
			"or bind it to 127.0.0.1 (the default).\n\n", *addr)
	}
	if *open {
		go openBrowser(url)
	}

	if err := srv.Run(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "tankerweb: %v\n", err)
		return 1
	}
	return 0
}

// browserAddr turns a listen address into one a browser can actually open:
// ":8080" and "0.0.0.0:8080" both mean localhost from where you are sitting.
func browserAddr(addr string) string {
	if strings.HasPrefix(addr, ":") {
		return "localhost" + addr
	}
	if rest, ok := strings.CutPrefix(addr, "0.0.0.0"); ok {
		return "localhost" + rest
	}
	return addr
}

func openBrowser(url string) {
	// Give the listener a moment to bind, so the browser does not race it to a
	// connection-refused page.
	time.Sleep(300 * time.Millisecond)
	var cmd string
	var args []string
	switch runtime.GOOS {
	case "darwin":
		cmd = "open"
	case "windows":
		cmd, args = "rundll32", []string{"url.dll,FileProtocolHandler"}
	default:
		cmd = "xdg-open"
	}
	exec.Command(cmd, append(args, url)...).Start()
}

// logr silences klog without it falling back to stderr.
func logr() klog.Logger {
	return klog.NewKlogr().V(10)
}
