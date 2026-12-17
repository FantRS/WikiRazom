"""Ізольований HTTPS Keycloak, SMTP у пам’яті, Chrome та справжні маршрути WikiRazom."""
import os, time, subprocess, shutil, tempfile, secrets, socket, re, ipaddress
from pathlib import Path
from datetime import datetime, timezone, timedelta
from email import message_from_bytes, policy
from queue import Queue
from contextlib import ExitStack
import requests, psutil, pyotp
from aiosmtpd.controller import Controller
from cryptography import x509
from cryptography.hazmat.primitives import serialization, hashes
from cryptography.hazmat.primitives.asymmetric import rsa
from playwright.sync_api import sync_playwright

host = "127.0.0.1"
def port():
    with socket.socket() as sock:
        sock.bind((host,0))
        return sock.getsockname()[1]

class Mail:
    async def handle_DATA(self, server, session, envelope):
        assert envelope.rcpt_tos == ["tester@example.invalid"]
        inbox.put(message_from_bytes(envelope.content, policy=policy.default))
        return "250 OK"

def stop(proc):
    if proc.poll() is None:
        children = psutil.Process(proc.pid).children(recursive=True)
        for child in reversed(children):
            with __import__('contextlib').suppress(psutil.NoSuchProcess):
                child.terminate()
        proc.terminate()
        proc.wait()
        psutil.wait_procs(children, timeout=5)

def certificate(folder):
    key = rsa.generate_private_key(public_exponent=65537,key_size=2048)
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,host)])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=1))
        .not_valid_after(now+timedelta(hours=2)).add_extension(x509.SubjectAlternativeName(
        [x509.IPAddress(ipaddress.ip_address(host))]),critical=False)
        .add_extension(x509.BasicConstraints(ca=True,path_length=None),critical=True).sign(key,hashes.SHA256()))
    pem = serialization.Encoding.PEM
    (folder/"key.pem").write_bytes(key.private_bytes(pem,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))
    (folder/"cert.pem").write_bytes(cert.public_bytes(pem))

inbox = Queue()
with ExitStack() as stack:
    tmp = Path(stack.enter_context(tempfile.TemporaryDirectory()))
    certificate(tmp)
    cert,key = str(tmp/"cert.pem"), str(tmp/"key.pem")
    kc = Path(os.environ["WIKI_TEST_KEYCLOAK"]) if os.getenv("WIKI_TEST_KEYCLOAK") else (
        Path(os.environ["LOCALAPPDATA"])/"WikiRazom/19/keycloak/keycloak-26.8.2"
    )
    shutil.copytree(kc,tmp/"kc",ignore=lambda path, names: ["data","conf"] if Path(path)==kc else [])
    (tmp/"kc/conf").mkdir()
    (tmp/"kc/conf/keycloak.conf").touch()
    smtp = Controller(Mail(),hostname=host,port=port())
    smtp.start()
    stack.callback(smtp.stop)
    base, wiki = [f"https://{host}:{port()}" for _ in range(2)]
    admin,old,new = [secrets.token_urlsafe(25) for _ in range(3)]
    proc = subprocess.Popen([str(tmp/"kc/bin/kc.bat"),"start","--cache=local","--http-enabled=false","--http-host="+host,
        "--https-port="+base.split(":")[-1],"--hostname="+base,"--https-certificate-file="+cert,
        "--https-certificate-key-file="+key,"--log-level=warn"],cwd=tmp/"kc",
        env=dict(os.environ,KC_BOOTSTRAP_ADMIN_USERNAME="fixture",KC_BOOTSTRAP_ADMIN_PASSWORD=admin),
        stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    stack.callback(stop,proc)
    session=requests.Session()
    session.trust_env=False
    session.verify=cert
    for _ in range(120):
        if proc.poll() is not None: raise RuntimeError("Keycloak startup")
        try:
            result=session.post(base+"/realms/master/protocol/openid-connect/token",timeout=4,
                data=dict(client_id="admin-cli",grant_type="password",username="fixture",password=admin))
            result.raise_for_status()
            break
        except requests.exceptions.SSLError: raise
        except requests.ConnectionError: time.sleep(1)
    else: raise RuntimeError("Keycloak timeout")
    session.headers["Authorization"]="Bearer "+result.json()["access_token"]
    realms=base+"/admin/realms"
    import json
    policy_file=Path(__file__).resolve().parents[2]/"docs/keycloak-mfa.json"
    realm=dict(realm="proof",enabled=True,**json.loads(policy_file.read_text("utf8")),
        smtpServer=dict(host=host,port=str(smtp.port),**{"from":"wiki@example.invalid"}),
        users=[dict(username="tester",email="tester@example.invalid",firstName="Test",lastName="User",
            enabled=True,emailVerified=True,credentials=[dict(type="password",value=old,temporary=False)])],
        clients=[dict(clientId="proof",publicClient=True,standardFlowEnabled=True,
            redirectUris=[wiki+"/api/identity/callback"],attributes={"pkce.code.challenge.method":"S256"})])
    response=session.post(realms,json=realm,timeout=25)
    response.raise_for_status()
    sub=session.get(realms+"/proof/users",timeout=10).json()[0]["id"]
    node=subprocess.Popen(["node","--import","tsx","scripts/mfa-fixture.mjs"],cwd=Path(__file__).resolve().parents[1],
        env=dict(os.environ,NODE_EXTRA_CA_CERTS=cert,TEST_KEY=key,PUBLIC_URL=wiki,WIKI_REQUIRE_MFA="1",
            WIKI_OIDC_ISSUER=base+"/realms/proof",WIKI_OIDC_CLIENT="proof",TEST_SUB=sub,NODE_ENV="test"),
        stdout=subprocess.PIPE,text=True)
    stack.callback(stop,node)
    assert node.stdout.readline().strip()=="READY"
    print("HTTPS ready",flush=True)
    pw=stack.enter_context(sync_playwright())
    browser=pw.chromium.launch(channel="chrome")
    stack.callback(browser.close)
    def begin(weak=False):
        page=browser.new_page(ignore_https_errors=True)
        page.set_default_timeout(25000)
        start=page.request.post(wiki+"/api/identity/start",headers={"Origin":wiki},data={})
        assert start.ok, start.status
        target=start.json()["url"]
        if weak:
            from urllib.parse import urlsplit, parse_qsl, urlencode
            url=urlsplit(target)
            target=url._replace(query=urlencode([(k,v) for k,v in parse_qsl(url.query) if k not in ("acr_values","claims")]+[("acr_values","1")])).geturl()
        page.goto(target)
        return page
    def password(page,value):
        page.fill("#username","tester")
        page.fill("#password",value)
        page.click("#kc-login")
    def verified(page):
        assert page.url==wiki+"/", page.url.split("?")[0].split("/")[-1]
        assert page.request.get(wiki+"/api/auth/me").ok
    p=begin()
    password(p,old)
    p.click("#mode-manual")
    otp=pyotp.TOTP(p.locator("#kc-totp-secret-key").inner_text().replace(" ",""))
    p.fill("#totp",otp.now())
    p.fill("#userLabel","Test")
    p.click("#saveTOTPBtn")
    verified(p)
    first_session=p
    print("OTP enrollment OK",flush=True)
    weak=begin(True)
    password(weak,old)
    assert weak.url==wiki+"/login?identity=failed" or weak.locator("#otp").count()==1
    assert not weak.request.get(wiki+"/api/auth/me").ok
    print("Low ACR", "denied" if weak.url.startswith(wiki) else "OTP still required",flush=True)
    p=begin()
    p.locator('a[href*="reset-credentials"]').first.click()
    p.fill("#username","tester")
    p.locator('[type=submit]').first.click()
    msg=inbox.get(timeout=12).get_body(preferencelist=("plain",)).get_content()
    link=re.search(r'https://[^\s<>]+',msg)[0]
    assert link.startswith(base+"/")
    p.goto(link)
    print("Reset email received",flush=True)
    assert p.locator("#otp").count()==1
    time.sleep(31-time.time()%30)
    p.fill("#otp",otp.now())
    p.click("#kc-login")
    p.fill("#password-new",new)
    p.fill("#password-confirm",new)
    p.locator('[type=submit]').first.click()
    replay=browser.new_page(ignore_https_errors=True)
    replay.goto(link)
    assert not replay.locator("#password-new,#otp,#totp").count()
    p=begin()
    password(p,old)
    p.wait_for_selector("#password")
    assert not p.locator("#otp").count() and not p.request.get(wiki+"/api/auth/me").ok
    password(p,new)
    p.fill("#otp",str((int(otp.now())+1)%1000000).zfill(6))
    p.click("#kc-login")
    p.wait_for_selector("#otp")
    assert not p.request.get(wiki+"/api/auth/me").ok
    time.sleep(31-time.time()%30)
    p.fill("#otp",otp.now())
    p.click("#kc-login")
    verified(p)
    assert p.request.post(wiki+"/api/auth/logout-all",headers={"Origin":wiki}).status==204
    for session_page in (first_session,p):
        assert session_page.request.get(wiki+"/api/auth/me").status==401
    print("All wiki sessions revoked OK")
    print("Reset, single-use link, old password, wrong OTP, new password + OTP OK")
