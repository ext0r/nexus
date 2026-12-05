package main

import (
	"bytes"
	"context"
	"os/exec"
	"regexp"
	"time"
)

// DefaultActions is written into a newly paired config. A config without an "actions" field allows logs only.
var DefaultActions = []string{"nginx", "php8.3-fpm", "mariadb"}

var unitPattern = regexp.MustCompile(`^[A-Za-z0-9@._-]+$`)

const maxActionOutput = 64 * 1024

type ActionCommand struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	Unit string `json:"unit"`
}

type ActionResult struct {
	Ok     bool   `json:"ok"`
	Output string `json:"output"`
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// CheckAction is the agent's own gate, so the API alone can never widen what runs here:
// logs for any watched unit, restart only for a watched unit also listed under "actions".
func CheckAction(cfg AgentConfig, kind, unit string) string {
	if !unitPattern.MatchString(unit) || !contains(cfg.Services, unit) {
		return "This unit is not watched on this server."
	}
	switch kind {
	case "logs":
		return ""
	case "restart":
		if contains(cfg.Actions, unit) {
			return ""
		}
		return "Restart is not allowed for this unit in the agent config (actions)."
	}
	return "Unknown action."
}

func RunAction(cfg AgentConfig, cmd ActionCommand) ActionResult {
	if reason := CheckAction(cfg, cmd.Kind, cmd.Unit); reason != "" {
		return ActionResult{Ok: false, Output: reason}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var c *exec.Cmd
	if cmd.Kind == "restart" {
		c = exec.CommandContext(ctx, "systemctl", "restart", cmd.Unit)
	} else {
		c = exec.CommandContext(ctx, "journalctl", "-u", cmd.Unit, "-n", "200", "--no-pager", "-o", "short-iso")
	}
	var out bytes.Buffer
	c.Stdout = &out
	c.Stderr = &out
	err := c.Run()
	text := out.String()
	if len(text) > maxActionOutput {
		text = text[len(text)-maxActionOutput:]
	}
	if err != nil {
		if text == "" {
			text = err.Error()
		}
		return ActionResult{Ok: false, Output: text}
	}
	if cmd.Kind == "restart" && text == "" {
		text = cmd.Unit + " restarted."
	}
	return ActionResult{Ok: true, Output: text}
}
