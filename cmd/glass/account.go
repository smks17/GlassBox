package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"glass/internal/engine"
)

type accountClient struct {
	base, token string
	client      http.Client
}

func newAccountClient() (*accountClient, error) {
	base := strings.TrimRight(os.Getenv("GLASS_API_URL"), "/")
	if base == "" {
		base = "http://localhost:8001"
	}
	u, err := url.Parse(base)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("invalid GLASS_API_URL")
	}
	local := u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback()
	if u.Scheme != "https" && !(u.Scheme == "http" && local) {
		return nil, fmt.Errorf("GLASS_API_URL requires HTTPS or loopback HTTP")
	}
	return &accountClient{base, os.Getenv("GLASS_API_TOKEN"), http.Client{
		Timeout:       30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

func (c *accountClient) login(reader *bufio.Reader) error {
	fmt.Fprint(os.Stderr, "GlassBox account: ")
	username, ok := scanLogin(reader, os.Stderr, os.Stderr)
	if !ok {
		return fmt.Errorf("account login canceled")
	}
	password, ok := scanPassword(reader, os.Stderr, os.Stderr)
	if !ok {
		return fmt.Errorf("account login canceled")
	}
	body, err := json.Marshal(map[string]string{"username": strings.TrimSpace(username), "password": password})
	if err != nil {
		return err
	}
	var user struct{ Credential string }
	if err := c.request(http.MethodPost, "/auth/login", bytes.NewReader(body), &user); err != nil {
		return err
	}
	if user.Credential == "" {
		return fmt.Errorf("account API did not issue a CLI credential")
	}
	c.token = user.Credential
	return nil
}

func (c *accountClient) request(method, path string, body io.Reader, result any) error {
	req, err := http.NewRequest(method, c.base+"/api/v1"+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("X-Auth-Mode", "cli")
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("account API returned %s", resp.Status)
	}
	if result == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(result)
}

var sessionID = regexp.MustCompile(`^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$`)

func (c *accountClient) restore(app *engine.App, id string) error {
	if !sessionID.MatchString(id) {
		return fmt.Errorf("invalid session ID")
	}
	var session struct{ Snapshot []byte }
	if err := c.request(http.MethodGet, "/sessions/"+id, nil, &session); err != nil {
		return err
	}
	return app.RestoreManaged(session.Snapshot, false)
}

func (c *accountClient) save(app *engine.App, name string) (string, error) {
	data, err := app.SnapshotManaged(false)
	if err != nil {
		return "", err
	}
	body, err := json.Marshal(map[string]any{"name": name, "client_id": rand.Text(), "snapshot": data})
	if err != nil {
		return "", err
	}
	var session struct{ ID string }
	if err := c.request(http.MethodPost, "/sessions", bytes.NewReader(body), &session); err != nil {
		return "", err
	}
	if !sessionID.MatchString(session.ID) {
		return "", fmt.Errorf("account API returned an invalid session ID")
	}
	return session.ID, nil
}
