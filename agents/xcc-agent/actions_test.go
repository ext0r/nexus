package main

import "testing"

func TestCheckAction(t *testing.T) {
	cfg := AgentConfig{Services: []string{"nginx", "docker", "mariadb"}, Actions: []string{"nginx", "mariadb", "php8.3-fpm"}}
	cases := []struct {
		kind, unit string
		ok         bool
	}{
		{"logs", "nginx", true},
		{"logs", "docker", true},
		{"restart", "nginx", true},
		{"restart", "docker", false},     // watched, but not in actions
		{"restart", "php8.3-fpm", false}, // in actions, but not watched
		{"logs", "nginx; reboot", false},
		{"reboot", "nginx", false},
	}
	for _, c := range cases {
		if got := CheckAction(cfg, c.kind, c.unit) == ""; got != c.ok {
			t.Errorf("%s %s: allowed=%v, want %v", c.kind, c.unit, got, c.ok)
		}
	}
	if CheckAction(AgentConfig{Services: []string{"nginx"}}, "restart", "nginx") == "" {
		t.Error("a config without actions must not allow restart")
	}
}
