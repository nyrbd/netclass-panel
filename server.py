"""NetClass. Local HTTPS, SQLite and a browser/Windows station API."""
import argparse, base64, hashlib, hmac, ipaddress, json, os, re, secrets, socket, sqlite3, ssl
import subprocess, sys, tempfile, threading, time
from contextlib import closing
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from pkt_agent import generate

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("NETCLASS_DATA", ROOT / "data")).resolve()
DB = DATA / "class.db"
ON_RENDER = "RENDER" in os.environ
frames, failures = {}, {}
lock = threading.RLock()
build_lock = threading.Lock()
now = lambda: int(time.time())
digest = lambda value: hashlib.sha256(value.encode()).hexdigest()

def connection():
    db = sqlite3.connect(DB, timeout=8)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db

def init():
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(connection()) as db, db:
        db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS logins(token TEXT PRIMARY KEY,expires INTEGER);
        CREATE TABLE IF NOT EXISTS pcs(id INTEGER PRIMARY KEY,name TEXT UNIQUE,token TEXT UNIQUE,until_ts INTEGER DEFAULT 0,minutes INTEGER DEFAULT 0,browser_at INTEGER DEFAULT 0,agent_at INTEGER DEFAULT 0,ip TEXT DEFAULT '',agent_ip TEXT DEFAULT '',disk REAL,ram REAL);
        CREATE TABLE IF NOT EXISTS pc_network(
            pc INTEGER PRIMARY KEY REFERENCES pcs(id), seen INTEGER NOT NULL,
            ip TEXT NOT NULL, gateway TEXT, vlan INTEGER, dhcp INTEGER
        );
        CREATE TABLE IF NOT EXISTS browser_sessions(token TEXT PRIMARY KEY,pc INTEGER REFERENCES pcs,expires INTEGER);
        CREATE TABLE IF NOT EXISTS tickets(token TEXT PRIMARY KEY,pc INTEGER REFERENCES pcs,expires INTEGER);
        CREATE TABLE IF NOT EXISTS aps(id INTEGER PRIMARY KEY,name TEXT UNIQUE,token TEXT UNIQUE,seen INTEGER DEFAULT 0);
        CREATE TABLE IF NOT EXISTS stations(ap INTEGER REFERENCES aps,mac TEXT,ip TEXT,rssi INTEGER,PRIMARY KEY(ap,mac));
        CREATE TABLE IF NOT EXISTS requests(id INTEGER PRIMARY KEY,pc INTEGER REFERENCES pcs,minutes INTEGER,note TEXT,status TEXT,created INTEGER);
        CREATE UNIQUE INDEX IF NOT EXISTS requests_pending ON requests(pc) WHERE status='pending';
        CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,at INTEGER,msg TEXT);
        """)
        env_pw = os.environ.get('ADMIN_PASSWORD', '').strip()
        if env_pw:
            db.execute("insert or replace into meta values('admin',?)", (digest(env_pw),))
        elif not db.execute("select 1 from meta where k='admin'").fetchone():
            password=secrets.token_urlsafe(15)
            db.execute("insert into meta values('admin',?)",(digest(password),))
            path=DATA/'admin-password.txt'
            path.write_text(password+'\n')
            path.chmod(0o600)
            print(f'Әкімші құпиясөзі сақталды: {path}', flush=True)

def event(db, text):
    db.execute('insert into events(at,msg) values(?,?)',(now(),text))
    db.execute('delete from events where id < (select max(id)-500 from events)')

def private(value):
    try:
        address=ipaddress.IPv4Address(value)
        return address.is_loopback or any(address in ipaddress.IPv4Network(p) for p in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16'))
    except ValueError:
        return False

def certs(address):
    ca,key,crt,leaf = (DATA/n for n in ['class-ca.crt','class-ca.key','server.crt','server.key'])
    if not ca.exists():
        subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-sha256','-nodes','-days','1825','-subj','/CN=NetClass Local CA','-config',str(ROOT/'tools/ca.cnf'),'-keyout',str(key),'-out',str(ca)],check=True,stderr=subprocess.DEVNULL)
        key.chmod(0o600)
    with tempfile.TemporaryDirectory() as tmp:
        req=Path(tmp)/'tls.csr'
        ext=Path(tmp)/'ext'
        ext.write_text('basicConstraints=critical,CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost,IP:127.0.0.1'+(',IP:'+address if address!='127.0.0.1' else '')+'\n')
        subprocess.run(['openssl','req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=NetClass','-keyout',str(leaf),'-out',str(req)],check=True,stderr=subprocess.DEVNULL)
        subprocess.run(['openssl','x509','-req','-in',str(req),'-CA',str(ca),'-CAkey',str(key),'-set_serial',str(secrets.randbits(112) or 1),'-days','180','-sha256','-extfile',str(ext),'-out',str(crt)],check=True,stderr=subprocess.DEVNULL)
        leaf.chmod(0o600)
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version=ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(crt,leaf)
    return ctx

class Error(Exception):
    def __init__(self,code,msg):
        self.code,self.msg=code,msg

def check(test,code,msg):
    if not test: raise Error(code,msg)

def label(data):
    name=data.get('name','')
    check(isinstance(name,str) and 1<=len(name.strip())<=60,400,'Атау 1–60 таңба болсын')
    return name.strip()

def metric(value):
    if value is None: return None
    check(type(value) in (float,int) and 0<=value<=100,400,'Метрика 0–100 болуы керек')
    return round(value,1)

def save_network(db, pc_id, data):
    """Store one authenticated seat agent's interface snapshot."""
    check(isinstance(data, dict), 400, 'Желі есебі объект болуы керек')
    address = str(ipaddress.IPv4Address(data.get('ip', '')))
    gateway = data.get('gateway') or None
    if gateway:
        gateway = str(ipaddress.IPv4Address(gateway))
    vlan = data.get('vlan')
    dhcp = data.get('dhcp')
    check(vlan is None or (type(vlan) is int and 1 <= vlan <= 4094), 400, 'VLAN жарамсыз')
    check(dhcp is None or type(dhcp) is bool, 400, 'DHCP күйі жарамсыз')
    db.execute('insert or replace into pc_network values(?,?,?,?,?,?)',
               (pc_id, now(), address, gateway, vlan, dhcp))


def seat_network(db, pc_id, peer_ip):
    row = db.execute('select ip,gateway,vlan,dhcp from pc_network where pc=? and seen>?',
                     (pc_id, now() - 25)).fetchone()
    if row:
        data = dict(row)
        if data['dhcp'] is not None:
            data['dhcp'] = bool(data['dhcp'])
        return dict(source='agent', **data)
    return dict(source='browser', ip=peer_ip, gateway=None, vlan=None, dhcp=None)


class API(BaseHTTPRequestHandler):
    server_version='NetClass'
    def log_message(self,*args): pass
    def send_data(self,status,data=b'',kind='application/json; charset=utf-8',headers=None):
        # Publish a successful mutation before a browser can send its next request.
        if status < 300 and getattr(self, 'db', None) and self.db.in_transaction:
            self.db.commit()
        self.send_response(status)
        for k,v in {'Content-Type':kind,'Content-Length':str(len(data)),'Cache-Control':'no-store',
                    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',**(headers or {})}.items():
            self.send_header(k,v)
        self.end_headers()
        self.wfile.write(data)
    def reply(self,data,headers=None):
        self.send_data(200,json.dumps(data,ensure_ascii=False).encode(),headers=headers)
    def cookie(self,name):
        c=SimpleCookie()
        c.load(self.headers.get('Cookie',''))
        return c[name].value if name in c else ''
    def issue(self,name,value,age):
        return {'Set-Cookie':f'{name}={value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={age}'}
    def bearer(self):
        return self.headers.get('Authorization','').removeprefix('Bearer ')
    def wifi(self,db):
        if ON_RENDER or self.ip=='127.0.0.1': return
        check(db.execute('select 1 from stations join aps on aps.id=stations.ap where ip=? and seen>?',(self.ip,now()-45)).fetchone(),403,'Әкімшіге осы Wi-Fi желісінен кір. Нүкте есебінің мерзімі 45 секунд.')
    def admin(self,db):
        self.wifi(db)
        check(db.execute('select 1 from logins where token=? and expires>?',(digest(self.cookie('nc_admin')),now())).fetchone(),401,'Әкімші ретінде кір')
    def pc(self,db,agent=False):
        token=self.bearer()
        if agent:
            row=db.execute('select * from pcs where token=?',(digest(token),)).fetchone() if token else None
        else:
            row=db.execute('select pcs.* from browser_sessions b join pcs on pcs.id=b.pc where b.token=? and b.expires>?',(digest(self.cookie('nc_pc')),now())).fetchone()
        check(row,401,'ПК тіркеу кодын енгіз')
        return row
    def slow_guard(self,action):
        k=(self.ip,action)
        with lock:
            failures[k]=[t for t in failures.get(k,[]) if t>now()-60]
            check(len(failures[k])<12,429,'Бір минуттан кейін қайтала')
            failures[k].append(now())
    def do_GET(self): self.handle_api(False)
    def do_POST(self): self.handle_api(True)
    def handle_api(self,post):
        try:
            self.ip=self.client_address[0]
            if not ON_RENDER:
                check(private(self.ip),403,'Тек жергілікті желі')
            host=self.headers.get('Host','')
            if not ON_RENDER:
                check(host in self.server.hosts,403,'Жергілікті сервер адресін қолдан')
            self.path_only=urlsplit(self.path).path
            body={}
            if post:
                origin=self.headers.get('Origin')
                check(origin is None or origin in ('https://'+host, 'http://'+host),403,'Сұрау көзі жарамсыз')
                check(self.headers.get_content_type()=='application/json',415,'application/json қажет')
                size=int(self.headers.get('Content-Length','0'))
                check(0<size<=250000,413,'Сұрау өлшемі жарамсыз')
                body=json.loads(self.rfile.read(size))
                check(isinstance(body,dict),400,'JSON объект қажет')
            with closing(connection()) as db, db:
                self.db = db
                self.dispatch(db,body,post)
        except Error as e: self.send_data(e.code,json.dumps({'error':e.msg},ensure_ascii=False).encode())
        except (ValueError,KeyError,TypeError,sqlite3.IntegrityError) as e:
            self.send_data(400,json.dumps({'error':str(e)},ensure_ascii=False).encode())
        except (ConnectionError,ssl.SSLError): pass
        except Exception as e:
            print('Request failed:',type(e).__name__,str(e),file=sys.stderr)
            self.send_data(500,b'{"error":"Server error"}')
    def dispatch(self,db,b,post):
        p=self.path_only
        if not post and p in ('/men', '/men/'):
            p='/client'
        if not post and p in ('/admin', '/admin/'):
            p='/'
        if not post:
            has_ticket = p.startswith('/lesson/')
            if has_ticket:
                key = digest(p.removeprefix('/lesson/'))
                used = db.execute('delete from tickets where token=? and expires>? and pc in (select id from pcs where until_ts>?)',(key,now(),now())).rowcount
                check(used,403,'Сабақты клиент бетінен қайта аш')
                p='/lesson'
            if p in ('/','/client','/app.js','/client.js','/api.js','/style.css','/lesson'):
                if p=='/': self.wifi(db)
                if p=='/lesson' and not has_ticket: check(self.pc(db)['until_ts']>now(),403,'Сеанс аяқталды')
                file={'/':'admin.html','/client':'client.html','/app.js':'app.js','/client.js':'client.js','/api.js':'api.js','/style.css':'style.css','/lesson':'polydev.html'}[p]
                kind={'.js':'application/javascript','.html':'text/html','.css':'text/css'}[Path(file).suffix]
                headers={'Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' blob: data:; frame-src 'self'; frame-ancestors 'none'; object-src 'none'"} if p in ('/','/client') else {}
                if p=='/lesson':
                    headers={'Content-Security-Policy':"sandbox allow-scripts; frame-ancestors 'self'; form-action 'none'; connect-src https://generativelanguage.googleapis.com"}
                return self.send_data(200,(ROOT/'web'/file).read_bytes(),kind+'; charset=utf-8',headers)
            if p in ('/noc.css', '/media/canopy.jpg', '/media/servers.jpg'):
                mime = 'text/css; charset=utf-8' if p.endswith('.css') else 'image/jpeg'
                return self.send_data(200, (ROOT / 'web' / p[1:]).read_bytes(), mime)
            if p == '/api/diagnostic-agent':
                self.admin(db)
                return self.send_data(200, (ROOT / 'tools/diagnostic_agent.py').read_bytes(),
                                      'application/octet-stream',
                                      {'Content-Disposition': 'attachment; filename="diagnostic_agent.py"'})
            if p=='/api/plus-kit':
                self.admin(db)
                return self.send_data(200,(ROOT/'examples/PKT_ChatGPT_Kit.zip').read_bytes(),'application/zip',{'Content-Disposition':'attachment; filename=PKT_ChatGPT_Kit.zip'})
            if p=='/api/state':
                self.admin(db)
                pcs=[dict(r) for r in db.execute('select id,name,until_ts,minutes,ip,agent_ip,browser_at,agent_at,disk,ram from pcs order by id')]
                aps=[dict(r) for r in db.execute('select id,name,seen from aps order by id')]
                for ap in aps:
                    ap['stations']=[dict(r) for r in db.execute('select mac,ip,rssi from stations where ap=? order by mac',(ap['id'],))]
                with lock:
                    for pc in pcs:
                        frame=frames.get(pc['id'])
                        pc['sharing']=bool(frame and frame[0]>now()-10 and pc['until_ts']>now())
                return self.reply(dict(now=now(),pcs=pcs,aps=aps,requests=[dict(r) for r in db.execute("select r.*,pcs.name from requests r join pcs on pcs.id=r.pc where status='pending' order by r.id")],events=[dict(r) for r in db.execute('select at,msg from events order by id desc limit 40')]))
            if p.startswith('/api/frame/'):
                self.admin(db)
                n=int(p.split('/')[-1])
                row=db.execute('select until_ts from pcs where id=?',(n,)).fetchone()
                with lock: frame=frames.get(n)
                check(row and row[0]>now() and frame and frame[0]>now()-10,404,'Экран көрсетілімі тоқтаған')
                return self.send_data(200,frame[1],'image/jpeg')
        if post:
            if p=='/api/login':
                self.wifi(db)
                self.slow_guard('login')
                check(hmac.compare_digest(digest(b.get('password','')),db.execute("select v from meta where k='admin'").fetchone()[0]),401,'Құпиясөз қате')
                token=secrets.token_urlsafe(32)
                db.execute('delete from logins where expires<=?',(now(),))
                db.execute('insert into logins values(?,?)',(digest(token),now()+28800))
                return self.reply({},self.issue('nc_admin',token,28800))
            if p=='/api/logout':
                db.execute('delete from logins where token=?',(digest(self.cookie('nc_admin')),))
                return self.reply({},self.issue('nc_admin','',0))
            if p in ('/api/pcs','/api/aps'):
                self.admin(db)
                name=label(b)
                token=secrets.token_urlsafe(24)
                table='pcs' if p.endswith('pcs') else 'aps'
                cur=db.execute(f'insert into {table}(name,token) values(?,?)',(name,digest(token)))
                event(db,f'{name} тіркелді')
                return self.reply(dict(id=cur.lastrowid,token=token))
            if p=='/api/request-time':
                pc=self.pc(db)
                minutes,note=b.get('minutes'),b.get('note','')
                check(type(minutes) is int and 1<=minutes<=720 and isinstance(note,str) and len(note)<=180,400,'1–720 минут және 180 таңбаға дейінгі түсіндірме енгіз')
                row=db.execute("insert or ignore into requests(pc,minutes,note,status,created) values(?,?,?,'pending',?)",(pc['id'],minutes,note.strip(),now()))
                check(row.rowcount,409,'Алдыңғы сұрау қаралып жатыр')
                event(db,f"{pc['name']} · {minutes} минут сұрады")
                return self.reply({'status':'pending'})
            if p=='/api/decide':
                self.admin(db)
                decision=b.get('decision')
                check(decision in ('approved','denied'),400,'Шешім жарамсыз')
                rid=b.get('id')
                updated=db.execute("update requests set status=? where id=? and status='pending'",(decision,rid))
                check(updated.rowcount,409,'Сұрау бұрын қаралған')
                r=db.execute('select requests.*,pcs.name from requests join pcs on pcs.id=requests.pc where requests.id=?',(rid,)).fetchone()
                if decision=='approved':
                    db.execute('update pcs set until_ts=max(until_ts,?)+?,minutes=case when until_ts>? then minutes+? else ? end where id=?',(now(),r['minutes']*60,now(),r['minutes'],r['minutes'],r['pc']))
                event(db,r['name']+' · '+str(r['minutes'])+' мин · '+('мақұлданды' if decision=='approved' else 'қабылданбады'))
                return self.reply({'status':decision})
            if p=='/api/session':
                self.admin(db)
                pid,mins=b.get('id'),b.get('minutes')
                check(type(mins) is int and 0<=mins<=720,400,'0–720 минут енгіз')
                pc=db.execute('select name from pcs where id=?',(pid,)).fetchone()
                check(pc,404,'ПК табылмады')
                end=now()+60*mins if mins else 0
                db.execute('update pcs set until_ts=?,minutes=? where id=?',(end,mins,pid))
                db.execute('delete from tickets where pc=?',(pid,))
                with lock: frames.pop(pid,None)
                event(db,f'{pc[0]} · {mins} минут берілді' if mins else f'{pc[0]} · сеанс тоқтатылды')
                return self.reply(dict(until_ts=end))
            if p=='/api/lesson-ticket':
                pc=self.pc(db)
                check(pc['until_ts']>now(),403,'Сеанс аяқталды')
                token=secrets.token_urlsafe(24)
                db.execute('delete from tickets where pc=? or expires<=?',(pc['id'],now()))
                db.execute('insert into tickets values(?,?,?)',(digest(token),pc['id'],now()+20))
                return self.reply({'url':'/lesson/'+token})
            if p=='/api/pair':
                self.slow_guard('pair')
                pc=db.execute('select id from pcs where token=?',(digest(b.get('code','')),)).fetchone()
                check(pc,401,'Тіркеу коды қате')
                token=secrets.token_urlsafe(32)
                db.execute('delete from browser_sessions where pc=? or expires<=?',(pc[0],now()))
                db.execute('insert into browser_sessions values(?,?,?)',(digest(token),pc[0],now()+2592000))
                return self.reply({},self.issue('nc_pc',token,2592000))
            if p in ('/api/heartbeat','/api/agent'):
                native=p.endswith('agent')
                pc=self.pc(db,native)
                # The Render peer is a reverse proxy, not the workstation's LAN IP.
                peer_ip = '' if ON_RENDER else self.ip
                if native:
                    if b.get('network') is not None:
                        save_network(db, pc['id'], b['network'])
                    else:
                        db.execute('delete from pc_network where pc=?', (pc['id'],))
                    address = seat_network(db, pc['id'], peer_ip)['ip']
                    db.execute('update pcs set agent_at=?,agent_ip=?,disk=?,ram=? where id=?',
                               (now(),address,metric(b.get('disk')),metric(b.get('ram')),pc['id']))
                else:
                    db.execute('update pcs set browser_at=?,ip=? where id=?',(now(),peer_ip,pc['id']))
                latest=db.execute('select status,minutes from requests where pc=? order by id desc limit 1',(pc['id'],)).fetchone()
                return self.reply(dict(name=pc['name'],now=now(),until_ts=pc['until_ts'],request=dict(latest) if latest else None,
                                       network=seat_network(db, pc['id'], peer_ip)))
            if p=='/api/screen':
                pc=self.pc(db)
                with lock:
                    if b.get('jpeg') is None:
                        frames.pop(pc['id'],None)
                    else:
                        check(pc['until_ts']>now(),403,'Сеанс аяқталды')
                        image=base64.b64decode(b['jpeg'],validate=True)
                        check(len(image)<=170000 and image.startswith(b'\xff\xd8\xff') and image.endswith(b'\xff\xd9'),400,'JPEG қажет')
                        frames[pc['id']]=(now(),image)
                return self.reply({})
            if p=='/api/ap-report':
                ap=db.execute('select id from aps where token=?',(digest(self.bearer()),)).fetchone()
                check(ap,401,'Нүкте токені қате')
                stations=b.get('stations')
                check(isinstance(stations,list) and len(stations)<=512,400,'Станциялар тізімі жарамсыз')
                db.execute('delete from stations where ap=?',(ap[0],))
                for s in stations:
                    mac=s['mac'].lower()
                    check(re.fullmatch(r'(?:[0-9a-f]{2}:){5}[0-9a-f]{2}',mac),400,'MAC қате')
                    ip=s.get('ip','')
                    check(not ip or (private(ip) and not ipaddress.IPv4Address(ip).is_loopback),400,'LAN IP қате')
                    signal=s.get('rssi')
                    check(signal is None or type(signal) is int and -128<=signal<=0,400,'RSSI қате')
                    db.execute('insert into stations values(?,?,?,?)',(ap[0],mac,ip,signal))
                db.execute('update aps set seen=? where id=?',(now(),ap[0]))
                return self.reply({})
            if p=='/api/pkt':
                self.admin(db)
                check(build_lock.acquire(blocking=False),429,'Басқа файл жасалып жатыр')
                try:
                    with tempfile.TemporaryDirectory() as tmp:
                        target=Path(tmp)/'lab.pkt'
                        name=generate(b,target)
                        event(db,f'{name}.pkt жасалды')
                        return self.send_data(200,target.read_bytes(),'application/octet-stream',{'Content-Disposition':f'attachment; filename="{name}.pkt"'})
                finally: build_lock.release()
        raise Error(404,'Бет табылмады')

def clean_frames():
    while True:
        time.sleep(5)
        with lock:
            for pid, frame in list(frames.items()):
                if frame[0] <= now()-10:
                    del frames[pid]

def available_ip():
    if sys.platform=='darwin':
        try:
            out=subprocess.check_output(['networksetup','-listallhardwareports'],text=True)
            m=re.search(r'Hardware Port: (?:Wi-Fi|AirPort)\nDevice: (\S+)',out)
            if m: return subprocess.check_output(['ipconfig','getifaddr',m[1]],text=True).strip()
        except (OSError,subprocess.CalledProcessError): pass
    return '127.0.0.1'

def main():
    cli=argparse.ArgumentParser()
    cli.add_argument('--ip',default=None,help='Wi-Fi IPv4 address')
    cli.add_argument('--port', type=int, default=os.environ.get("PORT", 8443))
    args = cli.parse_args()
    os.umask(0o077)
    address = None if ON_RENDER else (args.ip or available_ip())
    if address is not None and not private(address):
        cli.error('Wi-Fi желісінің жеке IPv4 адресін енгіз')
    init()
    with ThreadingHTTPServer(('0.0.0.0', args.port), API) as srv:
        if ON_RENDER:
            # The public HTTPS connection terminates at Render. Both session cookies stay Secure.
            print(f'Render HTTP сервері іске қосылды (0.0.0.0:{args.port})', flush=True)
        else:
            srv.hosts = {f'{host}:{args.port}' for host in ('localhost', '127.0.0.1', address)}
            srv.socket = certs(address).wrap_socket(srv.socket, server_side=True)
            print(f'Әкімші: https://localhost:{args.port}/admin\nКлиент: https://{address}:{args.port}/men', flush=True)
        threading.Thread(target=clean_frames, daemon=True).start()
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass

if __name__=='__main__': main()
