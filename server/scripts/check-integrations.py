"""Тест у тимчасовій вікі на порту 3427. Створює один тестовий акаунт локального Keycloak."""
import os,sys,subprocess, time, tempfile, secrets
from pathlib import Path
from playwright.sync_api import sync_playwright
from urllib.request import urlopen
base="http://127.0.0.1:3427"
def checks(browser):
    ctx=browser.new_context()
    page=ctx.new_page()
    page.set_default_timeout(12000)
    def post(route,data):
        r=ctx.request.post(base+"/api/"+route,data=data,headers={"Origin":base})
        assert r.ok,(route,r.status)
        return r.json()
    pwd=secrets.token_urlsafe(28)
    login={"email":"owner@example.org","password":pwd}
    post("auth/setup",dict(login,name="Власник"))
    user=post("auth/login",login)
    space=ctx.request.get(base+"/api/spaces/team").json()
    result=post("pages",{"title":"Відпустка працівника","contentMd":"Оформлення щорічної відпустки. Узгодьте дати відпочинку зі своїм керівником.","spaceId":space["id"]})
    doc=result["id"]
    r=ctx.request.post(base+"/api/pages/"+doc+"/attachments",headers={"Origin":base},multipart={"file":{"name":"readme.txt","mimeType":"text/plain","buffer":b"Safe document for the local scanner"}})
    assert r.status==201,r.status
    print("Defender attachment OK")
    diagram=post("spaces/"+space["id"]+"/diagrams",{"name":"Погодження","text":'node a process "Прийняти"'})
    r=ctx.request.post(base+"/studio/api/files/"+diagram["id"]+"?name=ok.txt",headers={"Origin":base,"Content-Type":"text/plain"},data=b"Safe test")
    assert r.status==201,r.status
    print("Defender Studio OK")
    page.goto(base)
    print("identity enabled",ctx.request.get(base+"/api/identity/status").json())
    issuer="http://127.0.0.1:18419"
    key=secrets.token_hex(7)
    def start(link):
        r=post("identity/start",{"link":link})
        assert r["url"].startswith(issuer)
        page.goto(r["url"])
    start(True)
    page.locator("#kc-registration a").click()
    for field,value in [("username",key),("email",key+"@example.org"),("firstName","Test"),("lastName","Local"),("password",pwd),("password-confirm",pwd)]:
        page.locator('[name="'+field+'"]').first.fill(value)
    page.locator('[type=submit]').first.click()
    page.wait_for_url(base+"/**")
    assert ctx.request.get(base+"/api/identity/status").json()["linked"]
    print("Keycloak link OK")
    ctx.clear_cookies()
    start(False)
    page.locator("#username").fill(key)
    page.locator("#password").fill(pwd)
    page.locator("#kc-login").click()
    page.wait_for_url(base+"/**")
    assert ctx.request.get(base+"/api/auth/me").json()["id"]==user["id"]
    print("Keycloak login OK")
    q="Як взяти відпустку"
    for i in range(90):
        hits=ctx.request.get(base+"/api/search",params={"q":q}).json()
        if any(x['pageId']==doc and not x["highlights"] for x in hits):break
        time.sleep(1)
    else: raise AssertionError("semantic match missing")
    print("semantic search OK")
    other=browser.new_context()
    post("admin/users",{"name":"Інший","email":"other@example.org","password":pwd})
    assert other.request.post(base+"/api/auth/login",headers={"Origin":base},data={"email":"other@example.org","password":pwd}).ok
    assert other.request.get(base+"/api/pages/"+doc).status==404
    r=other.request.get(base+"/api/search",params={"q":q})
    assert r.status==200 and r.json()==[]
    print("semantic permissions OK")
with tempfile.TemporaryDirectory() as tmp:
    env=dict(os.environ,PORT="3427",HOST="127.0.0.1",PUBLIC_URL=base,WIKIRAZOM_LOCAL_SETUP="1",
        NODE_ENV="test",DATABASE_URL="",PGLITE_DIR=tmp+"/pglite",STUDIO_DATA_DIR=tmp+"/studio",
        WIKI_IDENTITY="1",WIKI_SEMANTIC="1",WIKI_SCAN="defender",ANTHROPIC_API_KEY="",OPENAI_API_KEY="")
    node=["node","--import","tsx"]
    proc=subprocess.Popen(node+["src/index.ts"],env=env,stdout=subprocess.DEVNULL)
    try:
        for i in range(100):
            if proc.poll() is not None:raise RuntimeError("server stopped")
            try:
                with urlopen(base+"/api/health",timeout=1):break
            except OSError:time.sleep(.4)
        with sync_playwright() as pw:
            br=pw.chromium.launch(channel="chrome")
            checks(br)
            br.close()
    finally:
        if proc.poll() is None:subprocess.run(node+["scripts/stop.ts","--data",tmp],env=env,check=True)
        proc.wait(timeout=30)
