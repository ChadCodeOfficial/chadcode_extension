// Starts the plugin's program (bin/plugin.ts) with Bun, and downloads Bun
// the first time, so users install nothing themselves. Chad talks to the
// program over stdin/stdout: only Bun may use those, messages go to stderr.
package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"time"
)

const (
	bunVersion      = "1.3.14"
	releases        = "https://github.com/oven-sh/bun/releases/download/bun-v" + bunVersion + "/"
	downloadTimeout = 10 * time.Minute
)

type download struct{ url, sha256 string }

// The sums GitHub publishes for the release. "baseline": for older processors too.
var downloads = map[string]download{
	"darwin/arm64":  {releases + "bun-darwin-aarch64.zip", "d8b96221828ad6f97ac7ac0ab7e95872341af763001e8803e8267652c2652620"},
	"darwin/amd64":  {releases + "bun-darwin-x64-baseline.zip", "3e35ad6f53971a9834bf9e6786e2adf72b5f1921cc9a9c5fde073d2972944076"},
	"linux/arm64":   {releases + "bun-linux-aarch64.zip", "a27ffb63a8310375836e0d6f668ae17fa8d8d18b88c37c821c65331973a19a3b"},
	"linux/amd64":   {releases + "bun-linux-x64-baseline.zip", "a063908ae08b7852ca10939bbdc6ceed3ddabce8fb9402dce83d65d73b36e6c7"},
	"windows/amd64": {releases + "bun-windows-x64-baseline.zip", "538f9c846355d9e847b2671bc00c47da4229a0befb24df3282b739770f3b475f"},
}

func main() {
	if err := start(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "Media Viewer couldn't start:", err)
		os.Exit(1)
	}
}

func start(arguments []string) error {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	source, ok := downloads[platform]
	if !ok {
		return fmt.Errorf("no Bun for %s", platform)
	}
	folder, err := dataFolder()
	if err != nil {
		return err
	}
	name := "bun"
	if runtime.GOOS == "windows" {
		name = "bun.exe"
	}
	bun := filepath.Join(folder, "bun-"+bunVersion, name)
	if err := ensureInstalled(bun, source); err != nil {
		return fmt.Errorf("getting Bun: %w", err)
	}
	return run(bun, arguments)
}

// dataFolder is the plugin's own folder for what it keeps.
func dataFolder() (string, error) {
	if folder := os.Getenv("CHAD_PLUGIN_DATA"); folder != "" {
		return folder, nil
	}
	cache, err := os.UserCacheDir()
	return filepath.Join(cache, "chad-media-viewer"), err
}

// ensureInstalled puts the program inside source's zip at target, unless it's there.
func ensureInstalled(target string, source download) error {
	if _, err := os.Stat(target); err == nil {
		return nil
	}
	packed, err := fetch(source)
	if err != nil {
		return err
	}
	program, err := openProgram(packed, filepath.Base(target))
	if err != nil {
		return err
	}
	defer program.Close()
	return writeProgram(target, program)
}

func fetch(source download) ([]byte, error) {
	client := http.Client{Timeout: downloadTimeout}
	response, err := client.Get(source.url)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s: %s", source.url, response.Status)
	}
	content, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(content)
	if hex.EncodeToString(sum[:]) != source.sha256 {
		return nil, fmt.Errorf("%s: wrong checksum", source.url)
	}
	return content, nil
}

func openProgram(packed []byte, name string) (io.ReadCloser, error) {
	files, err := zip.NewReader(bytes.NewReader(packed), int64(len(packed)))
	if err != nil {
		return nil, err
	}
	for _, file := range files.File {
		if path.Base(file.Name) == name {
			return file.Open()
		}
	}
	return nil, fmt.Errorf("no %s in the download", name)
}

// writeProgram writes beside target and renames: another window starting at
// the same time never runs half a program.
func writeProgram(target string, program io.Reader) error {
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(target), "download-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, err = io.Copy(file, program)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := os.Chmod(file.Name(), 0o755); err != nil {
		return err
	}
	err = os.Rename(file.Name(), target)
	if _, statErr := os.Stat(target); statErr == nil {
		return nil // Windows: another window was first, and runs it already.
	}
	return err
}
