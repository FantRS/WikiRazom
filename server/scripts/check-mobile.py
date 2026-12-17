"""Сенсорний Chrome або WebKit (WRZ_BROWSER=webkit) на ізольованій вікі. Знімки лише з тестовими даними."""
import os, runpy, secrets
from pathlib import Path
from playwright.sync_api import expect

def check(browser,url):
    ctx=browser.new_context(viewport={"width":360,"height":780},is_mobile=True,has_touch=True,locale="uk-UA")
    p=ctx.new_page()
    errors=[]
    p.on("pageerror",lambda exc:errors.append(str(exc)))
    p.set_default_timeout(25000)
    def inspect(name):
        p.wait_for_timeout(550)
        w=p.viewport_size["width"]
        if os.getenv("WRZ_SHOTS"):
            p.screenshot(path=str(Path(os.environ["WRZ_SHOTS"])/f"{name}-{w}.png"))
        print(name,w,p.evaluate("""()=>[document.documentElement.scrollWidth,...Array.from(document.querySelectorAll('button,a,input')).filter(e=>{
        let r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.top<innerHeight&&r.left>=0&&r.right<=innerWidth&&r.height<34&&getComputedStyle(e).visibility==='visible'
        }).slice(0,8).map(e=>[e.getAttribute('aria-label')||e.innerText.slice(0,15)||e.id,Math.round(e.offsetHeight)])]"""),flush=True)
        assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
    p.goto(url)
    p.get_by_label("Ваше ім’я").first.wait_for()
    inspect("setup")
    p.get_by_label("Ваше ім’я").first.fill("Олена")
    p.locator("[name=email]").fill("owner@example.org")
    p.locator("[name=password]").fill(secrets.token_urlsafe(25))
    p.get_by_role("button",name="Створити вікі").tap()
    p.wait_for_url("**/s/team")
    p.wait_for_timeout(800)
    skip=p.get_by_text("Пропустити",exact=True).first
    if skip.is_visible():skip.tap()
    inspect("space")
    p.locator(".start-card").first.tap()
    p.wait_for_url("**/p/*")
    inspect("read")
    p.get_by_role("button",name="Редагувати",exact=True).first.tap()
    p.locator(".page-edit [contenteditable=true]").first.wait_for()
    inspect("edit")
    for w,h in [(320,568),(390,844),(844,390),(768,1024)]:
        p.set_viewport_size({"width":w,"height":h})
        inspect("edit")
    p.set_viewport_size({"width":360,"height":780})
    editor=p.locator(".page-edit [contenteditable=true]").first
    editor.tap()
    p.keyboard.press("Control+End")
    p.keyboard.press("Enter")
    p.keyboard.insert_text("Збережено з телефону")
    expect(editor).to_contain_text("Збережено з телефону",timeout=12000)
    with p.expect_response(lambda r: "/api/pages/" in r.url and r.request.method=="PATCH") as saved:
        p.get_by_role("button",name="Зберегти",exact=True).tap()
    assert saved.value.ok and "Збережено з телефону" in saved.value.json()["contentMd"]
    p.get_by_role("button",name="Редагувати",exact=True).first.wait_for()
    p.reload()
    expect(p.locator(".page-main")).to_contain_text("Збережено з телефону",timeout=15000)
    p.get_by_role("button",name="Меню",exact=True).first.tap()
    p.wait_for_timeout(340)
    inspect("menu")
    p.keyboard.press("Escape")
    p.goto(url+"/admin?tab=users")
    inspect("users")
    p.goto(url+"/admin?tab=status")
    p.get_by_text("Пам’ять процесу",exact=True).wait_for()
    p.get_by_role("button",name="Оновити показники").tap()
    p.get_by_text("PGlite",exact=True).wait_for()
    inspect("status")
    p.goto(url+"/admin?tab=settings")
    inspect("settings")
    p.goto(url+"/studio/")
    p.locator(".empty-home h2").wait_for()
    inspect("studio")
    p.get_by_role("button",name="Нова схема").tap()
    p.locator("#wikiCreate [name=title]").fill("Погодження відпустки")
    inspect("create")
    p.locator("#wikiCreate [type=submit]").tap()
    p.wait_for_url("**/studio/#p-*")
    p.wait_for_timeout(1400)
    p.locator("#pal [data-shape]").first.wait_for()
    inspect("diagram")
    p.locator("#pal [data-shape]").first.tap()
    expect(p.locator("#gN > *").first).to_be_attached()
    inspect("block")
    assert not errors,errors
    ctx.close()

if __name__=="__main__":
    suite=runpy.run_path(str(Path(__file__).with_name("check-browser.py")))
    suite["main"].__globals__["check_team"]=check
    suite["main"]()
