package main

import "testing"

func TestParseServiceRuntime(t *testing.T) {
  raw := "nimbus-000000000000000000000001\trunning\tUp 1 minute (healthy)\n" +
    "nimbus-000000000000000000000002\trunning\tUp 1 minute (unhealthy)\n" +
    "nimbus-000000000000000000000003\trunning\tUp 1 minute (health: starting)\n" +
    "nimbus-000000000000000000000004\texited\tExited (0)\n" +
    "nimbus-000000000000000000000005\trunning\tUp 1 minute\n" +
    "nimbus-000000000000000000000006\tpaused\tUp 1 minute (Paused)\n" +
    "nimbus-prev-000000000000000000000001-123\trunning\tUp 1 minute\n" +
    "other\trunning\tUp 1 minute"
  got := parseServiceRuntime(raw)
  want := map[string]string{
    "000000000000000000000001":"healthy", "000000000000000000000002":"unhealthy",
    "000000000000000000000003":"starting", "000000000000000000000004":"stopped",
    "000000000000000000000005":"running", "000000000000000000000006":"paused",
  }
  if len(got) != len(want) { t.Fatalf("unexpected inventory: %v", got) }
  for id, state := range want {
    if got[id] != state { t.Errorf("%s: got %s want %s", id, got[id], state) }
  }
  if got := parseServiceRuntime(""); got == nil || len(got) != 0 {
    t.Fatalf("empty successful listing must be an empty inventory, got %v", got)
  }
}
