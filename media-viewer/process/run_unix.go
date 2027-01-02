//go:build !windows

package main

import (
	"os"
	"syscall"
)

// run becomes Bun: no second process stays around.
func run(bun string, arguments []string) error {
	return syscall.Exec(bun, append([]string{bun}, arguments...), os.Environ())
}
