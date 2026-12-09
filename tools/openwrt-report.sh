#!/bin/sh
# OpenWrt. Run on the AP with iw, curl, ip, awk and the standard jshn library.
# Configuration files are root-only under /etc/netclass.
set -eu
. /usr/share/libubox/jshn.sh
base=$(cat /etc/netclass/url)
token=$(cat /etc/netclass/token)
case "$base" in https://*) ;; *) echo 'HTTPS URL required' >&2; exit 1;; esac
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
interfaces=$(iw dev | awk '/Interface / {name=$2} /type AP$/ {print name}')
[ -n "$interfaces" ] || { echo 'No active AP interface' >&2; exit 1; }
for iface in $interfaces; do
 iw dev "$iface" station dump | awk '/^Station /{if(mac!="")print mac,sig;mac=tolower($2);sig="?"} /^[[:space:]]*signal:/{sig=$2} END{if(mac!="")print mac,sig}'
done | sort -u -k1,1 > "$tmp"
json_init
json_add_array stations
while read -r mac rssi; do
 [ -n "$mac" ] || continue
 ip4=$(ip -4 neigh show | awk -v m="$mac" 'tolower($5)==m && $NF!="FAILED" {print $1;exit}')
 if [ -z "$ip4" ] && [ -r /tmp/dhcp.leases ]; then
   ip4=$(awk -v m="$mac" -v t="$(date +%s)" 'tolower($2)==m && ($1==0 || $1>t) {print $3;exit}' /tmp/dhcp.leases)
 fi
 json_add_object ''
 json_add_string mac "$mac"
 json_add_string ip "$ip4"
 if [ "$rssi" != '?' ] && [ -n "$rssi" ]; then json_add_int rssi "$rssi"; fi
 json_close_object
done < "$tmp"
json_close_array
json_dump | curl --silent --show-error --fail --max-time 6 --cacert /etc/netclass/class-ca.crt -H 'Content-Type: application/json' -H "Authorization: Bearer $token" --data-binary @- "$base/api/ap-report" >/dev/null
