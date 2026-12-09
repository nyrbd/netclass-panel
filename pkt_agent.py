"""Build validated LAN/VLAN exercises locally. Free text never becomes IOS or shell code."""
import copy
import ipaddress
import re
import sys
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "vendor"))
import pkt_builder
from pkt_builder.builder import build_lab
from pkt_core.codec.container import decode_bytes, encode_bytes

EXAMPLE = {"title": "College_Lab", "dhcp": True, "groups": [
    {"vlan": 10, "pcs": 2, "network": "192.168.10.0/24"},
    {"vlan": 20, "pcs": 2, "network": "192.168.20.0/24"}]}

def generate(plan, target):
    if isinstance(plan,dict) and plan.get('profile')=='campus_dhcp':
        from campus_lab import build_campus
        return build_campus(plan,target)
    if type(plan) is not dict or set(plan) != {"title", "dhcp", "groups"}:
        raise ValueError("Жоспарға title, dhcp және groups өрістері қажет")
    name, dynamic, groups = plan["title"], plan["dhcp"], plan["groups"]
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", name):
        raise ValueError("Файл атауына 1–40 латын әрпін, цифр, - немесе _ енгіз")
    if type(dynamic) is not bool or not isinstance(groups, list) or not 1 <= len(groups) <= 6:
        raise ValueError("1–6 VLAN енгіз. dhcp өрісіне true немесе false жаз")
    seen, networks, total = set(), set(), 0
    specs, links = [], []
    router = ["hostname R1", "interface GigabitEthernet0/0", " no ip address", " no shutdown", "!"]
    switch = ["hostname SW1"]
    for group in groups:
        if type(group) is not dict or set(group) != {"vlan", "pcs", "network"}:
            raise ValueError("Әр топқа vlan, pcs және network керек")
        vlan, count = group["vlan"], group["pcs"]
        net = ipaddress.IPv4Network(group["network"])
        if net.prefixlen != 24 or not any(net.subnet_of(ipaddress.IPv4Network(p)) for p in
                                          ("10.0.0.0/8","172.16.0.0/12","192.168.0.0/16")):
            raise ValueError("Әр топқа жеке /24 ішкі желі қажет")
        if type(vlan) is not int or not 2 <= vlan <= 1001 or vlan in seen or net in networks:
            raise ValueError("VLAN 2–1001 аралығында болуы керек. VLAN мен желілер қайталанбауы керек")
        if type(count) is not int or not 1 <= count <= 24-total:
            raise ValueError("Бір коммутаторға барлығы 24 ПК дейін жалғанады")
        seen.add(vlan)
        networks.add(net)
        gateway, mask = str(net[1]), str(net.netmask)
        switch += [f"vlan {vlan}", f" name GROUP_{vlan}", "!"]
        router += [f"interface GigabitEthernet0/0.{vlan}", f" encapsulation dot1Q {vlan}",
                   f" ip address {gateway} {mask}", "!"]
        if dynamic:
            router += [f"ip dhcp excluded-address {gateway} {net[99]}", f"ip dhcp pool VLAN{vlan}",
                       f" network {net.network_address} {mask}", f" default-router {gateway}", "!"]
        for n in range(count):
            total += 1
            pc, port = f"PC-{total}", f"FastEthernet0/{total}"
            specs.append(dict(name=pc, model="PC-PT", pos=[100+125*((total-1)%8),330+100*((total-1)//8)],
                              dhcp=dynamic, pc_ip=["0.0.0.0"]*3 if dynamic else [str(net[10+n]),mask,gateway]))
            switch += [f"interface {port}", " switchport mode access", f" switchport access vlan {vlan}",
                       " spanning-tree portfast", "!"]
            links.append(["SW1",port,pc,"FastEthernet0","copper"])
    switch += ["interface GigabitEthernet0/1"," switchport mode trunk"," switchport trunk allowed vlan "+",".join(map(str,sorted(seen))),"!"]
    for device, model, pos, lines in [("SW1","2960-24TT",[400,200],switch),("R1","2911",[400,80],router)]:
        specs.append(dict(name=device,model=model,pos=pos,cfg="\n".join(lines+["end"])))
    links.append(["SW1","GigabitEthernet0/1","R1","GigabitEthernet0/0","copper"])
    build_lab(pkt_builder.parse_spec(dict(devices=specs,links=links)),target,ROOT/"seed/base822.pkt")
    doc = decode_bytes(target.read_bytes())
    root = ET.fromstring(doc.xml)
    for eng in root.findall(".//DEVICES/DEVICE/ENGINE"):
        if eng.findtext("NAME") not in {"SW1","R1"}: continue
        for old in eng.findall("STARTUPCONFIG"): eng.remove(old)
        startup = copy.deepcopy(eng.find("RUNNINGCONFIG"))
        startup.tag = "STARTUPCONFIG"
        eng.append(startup)
        if eng.findtext("NAME") == "SW1":
            for vlan in sorted(seen):
                ET.SubElement(eng.find("VLANS"), "VLAN", number=str(vlan), name=f"GROUP_{vlan}", rspan="0")
    target.write_bytes(encode_bytes(ET.tostring(root,encoding="utf-8"),doc.format_name))
    check = ET.fromstring(decode_bytes(target.read_bytes()).xml)
    if not (check.findtext("VERSION").startswith("8.2.2") and len(check.findall(".//DEVICES/DEVICE"))==total+2
            and len(check.findall(".//LINKS/LINK"))==total+1):
        raise ValueError("Сақталған файлдың құрылымы тексеруден өтпеді")
    return name
