package main

import (
	"errors"
	"os"
	"os/exec"
)

// run starts Bun and ends as it ends (Windows can't replace a process).
func run(bun string, arguments []string) error {
	command := exec.Command(bun, arguments...)
	command.Stdin, command.Stdout, command.Stderr = os.Stdin, os.Stdout, os.Stderr
	err := command.Run()
	var ended *exec.ExitError
	if errors.As(err, &ended) {
		os.Exit(ended.ExitCode())
	}
	return err
}
