"""Extend the supplied 9.0.1 campus, preserving its devices and cable endpoints."""
from pathlib import Path
from xml.etree import ElementTree as ET
import re

def build_campus(plan, target):
    from pkt_core.builder.lab import Lab
    from pkt_core.codec.container import decode_bytes
    from pkt_builder.builder import copper_power
    keys = {'title','profile','nat','vlan20_pc'}
    if set(plan) != keys or not isinstance(plan['title'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,40}',plan['title']):
        raise ValueError('title, profile, nat, vlan20_pc өрістерін тексер')
    if any(type(plan[k]) is not bool for k in ('nat','vlan20_pc')):
        raise ValueError('nat және vlan20_pc үшін true немесе false қажет')
    lab = Lab(seed=str(Path(__file__).parent/'seed/campus901.pkt'))
    devices = {e.findtext('ENGINE/NAME'): e for e in lab.devs}
    lab._pos = 120
    def sid(name): return devices[name].findtext('ENGINE/SAVE_REF_ID')
    def add(model,name,x,y,**kw):
        ident=lab.add_device(model,name,x,y,**kw)
        devices[name]=lab._els[ident]
        # The office is both the container and the end of the parent path
        # for floor devices. Derive its path from the physical tree.
        ws=devices[name].find('WORKSPACE')
        container=ws.findtext('PHYSICAL_CPUR/CONTAINER_ID')
        parent=ws.findtext('PHYSICAL_CPUR/PARENT_PATH').split(',')
        leaf=ws.findtext('PHYSICAL').split(',')[-1]
        if parent[-1]!=container:
            parent.append(container)
        ws.find('PHYSICAL').text=','.join([*parent,leaf])
        copper_power(lab,ident)
        return devices[name].find('ENGINE')
    def config(engine,lines):
        for tag in ('STARTUPCONFIG','RUNNINGCONFIG'):
            node=engine.find(tag)
            if node is None: node=ET.SubElement(engine,tag)
            node.clear()
            for line in lines: ET.SubElement(node,'LINE').text=line
    def link(a,ap,b,bp,cross=False):
        lab.link(sid(a),ap,sid(b),bp)
        if cross: lab.net.find('LINKS')[-1].find('CABLE/TYPE').text='eCrossOver'
    if plan['vlan20_pc']:
        pc=add('PC-PT','VLAN20-PC',520,605,pc_ip=('0.0.0.0',)*3)
        pc.find('.//PORT/PORT_DHCP_ENABLE').text='true'
        link('A2','FastEthernet0/3','VLAN20-PC','FastEthernet0')
    if plan['nat']:
        edge=devices['DHCP'].find('ENGINE')
        lines=[l.text or '' for l in edge.findall('RUNNINGCONFIG/LINE')]
        block=''
        result=[]
        for line in lines:
            if line.strip()=='end': continue
            if not line.startswith(' '): block=line
            if block=='interface GigabitEthernet0/1' and line.strip() in ('shutdown','no ip address'): continue
            result.append(line)
            if line=='interface GigabitEthernet0/0': result.append(' ip nat inside')
            if line=='interface GigabitEthernet0/1':
                result.extend([' ip address 198.51.100.1 255.255.255.252',' ip nat outside',' no shutdown'])
            if line=='router ospf 1': result.append(' default-information originate')
        result.extend(['ip route 0.0.0.0 0.0.0.0 198.51.100.2','access-list 17 permit 172.16.10.0 0.0.0.255','access-list 17 permit 172.16.20.0 0.0.0.255','ip nat inside source list 17 interface GigabitEthernet0/1 overload','end'])
        config(edge,result)
        edge.findall('.//PORT')[1].find('POWER').text='true'
        isp=add('2911','ISP',1060,178)
        config(isp,['hostname ISP','interface GigabitEthernet0/0',' ip address 198.51.100.2 255.255.255.252',' no shutdown','!','interface GigabitEthernet0/1',' ip address 203.0.113.1 255.255.255.0',' no shutdown','!','end'])
        web=add('Server-PT','Public-Web',1250,178,pc_ip=('203.0.113.10','255.255.255.0','203.0.113.1'))
        web.find('HTTP_SERVER/ENABLED').text='1'
        for f in web.iter('FILE'):
            if f.findtext('NAME')=='index.html':
                f.find('FILE_CONTENT/TEXT').text='<html><body><h1>College NAT OK</h1></body></html>'
        link('DHCP','GigabitEthernet0/1','ISP','GigabitEthernet0/0',True)
        link('ISP','GigabitEthernet0/1','Public-Web','FastEthernet0',True)
    lab.save(str(target))
    check=ET.fromstring(decode_bytes(target.read_bytes()).xml)
    physical_paths={}
    def index_nodes(node, ancestors):
        path=(*ancestors,node.findtext('UUID_STR'))
        physical_paths[','.join(path)]=node.findtext('NAME')
        for child in node.findall('CHILDREN/NODE'):
            index_nodes(child,path)
    index_nodes(check.find('PHYSICALWORKSPACE/NODE'),())
    for device in check.findall('NETWORK/DEVICES/DEVICE'):
        if physical_paths.get(device.findtext('WORKSPACE/PHYSICAL'))!=device.findtext('ENGINE/NAME'):
            raise ValueError('Physical Workspace: invalid device path')
    if {e.findtext('ENGINE/NAME') for e in check.findall('NETWORK/DEVICES/DEVICE')}!=set(devices) or len(check.findall('NETWORK/LINKS/LINK'))!=15+int(plan['vlan20_pc'])+2*int(plan['nat']):
        raise ValueError('Топология тексеруден өтпеді')
    return plan['title']
