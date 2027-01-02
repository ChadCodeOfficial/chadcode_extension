package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A release like Bun's: one program in a folder, in a zip.
func zipWith(t *testing.T, name, content string) []byte {
	t.Helper()
	var packed bytes.Buffer
	writer := zip.NewWriter(&packed)
	file, err := writer.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	file.Write([]byte(content))
	writer.Close()
	return packed.Bytes()
}

func serve(t *testing.T, content []byte) (address string, requests *int) {
	requests = new(int)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		*requests++
		w.Write(content)
	}))
	t.Cleanup(server.Close)
	return server.URL, requests
}

func sumOf(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

func TestInstallsOnce(t *testing.T) {
	packed := zipWith(t, "bun-test/bun", "the program")
	address, requests := serve(t, packed)
	target := filepath.Join(t.TempDir(), "new folder", "bun")
	for range 2 {
		if err := ensureInstalled(target, download{address, sumOf(packed)}); err != nil {
			t.Fatal(err)
		}
	}
	content, _ := os.ReadFile(target)
	info, _ := os.Stat(target)
	if string(content) != "the program" || info.Mode().Perm()&0o100 == 0 {
		t.Fatalf("installed %q with mode %v", content, info.Mode())
	}
	if *requests != 1 {
		t.Fatalf("downloaded %d times", *requests)
	}
}

func TestRefusesOtherContent(t *testing.T) {
	packed := zipWith(t, "bun-test/bun", "tampered")
	address, _ := serve(t, packed)
	folder := t.TempDir()
	err := ensureInstalled(filepath.Join(folder, "bun"), download{address, sumOf([]byte("the real one"))})
	if err == nil || !strings.Contains(err.Error(), "checksum") {
		t.Fatalf("got %v", err)
	}
	if left, _ := os.ReadDir(folder); len(left) != 0 {
		t.Fatalf("left %v behind", left)
	}
}

func TestSaysWhatFailed(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	defer server.Close()
	err := ensureInstalled(filepath.Join(t.TempDir(), "bun"), download{server.URL, ""})
	if err == nil || !strings.Contains(err.Error(), "404") {
		t.Fatalf("got %v", err)
	}
	empty := zipWith(t, "README.md", "no program here")
	address, _ := serve(t, empty)
	if err := ensureInstalled(filepath.Join(t.TempDir(), "bun"), download{address, sumOf(empty)}); err == nil {
		t.Fatal("a zip without the program was accepted")
	}
}

func TestEveryPlatformHasItsBun(t *testing.T) {
	for _, platform := range []string{"darwin/arm64", "darwin/amd64", "linux/amd64", "linux/arm64", "windows/amd64"} {
		if bun := downloads[platform]; !strings.HasPrefix(bun.url, "https://github.com/oven-sh/bun/releases/") || len(bun.sha256) != 64 {
			t.Errorf("%s: %+v", platform, bun)
		}
	}
}
