package config

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"time"
)

// IsBlockedMetadataOrSpecialIP returns true for link-local (169.254.0.0/16, fe80::/10),
// unspecified (0.0.0.0, ::), multicast, AWS EC2 IPv6 IMDS (fd00:ec2::254), and Alibaba Cloud IMDS (100.100.100.200).
func IsBlockedMetadataOrSpecialIP(addr netip.Addr) bool {
	if !addr.IsValid() {
		return true
	}
	addr = addr.Unmap()
	if addr.IsUnspecified() || addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() || addr.IsMulticast() {
		return true
	}
	if addr == netip.MustParseAddr("fd00:ec2::254") || addr == netip.MustParseAddr("100.100.100.200") {
		return true
	}
	return false
}

// SafeDialContext returns a net.Dialer DialContext function that resolves DNS and blocks
// SSRF connections to cloud metadata, link-local, unspecified, and multicast IPs at connect time
// (defeating DNS rebinding and octal/decimal/hex IP representations).
func SafeDialContext(allowLoopbackAndPrivate bool) func(ctx context.Context, network, addr string) (net.Conn, error) {
	dialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		if strings.Contains(host, "%") {
			return nil, fmt.Errorf("ssrf guard blocked IPv6 zone identifier in %q", host)
		}
		ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if err != nil || len(ips) == 0 {
			return nil, fmt.Errorf("resolve %q failed: %w", host, err)
		}
		for _, ip := range ips {
			unmapped := ip.Unmap()
			if IsBlockedMetadataOrSpecialIP(unmapped) {
				return nil, fmt.Errorf("ssrf guard blocked metadata/special address %s for host %q", unmapped, host)
			}
			if !allowLoopbackAndPrivate && (unmapped.IsLoopback() || unmapped.IsPrivate()) {
				return nil, fmt.Errorf("ssrf guard blocked loopback/private address %s for host %q", unmapped, host)
			}
		}
		target := net.JoinHostPort(ips[0].Unmap().String(), port)
		return dialer.DialContext(ctx, network, target)
	}
}
