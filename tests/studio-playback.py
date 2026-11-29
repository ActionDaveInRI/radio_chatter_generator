"""Exercise the receiver as a game, with browser device speech disabled."""
import asyncio
import os
from pathlib import Path
import sys
from playwright.async_api import async_playwright

async def main():
    base=sys.argv[1]
    async with async_playwright() as pw:
        browser=await pw.chromium.launch(executable_path=os.environ.get('RADIO_TEST_CHROME'),args=['--no-sandbox','--autoplay-policy=no-user-gesture-required'])
        page=await browser.new_page()
        errors=[];urls=[]
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('response', lambda r: urls.append((r.url,r.status)))
        await page.add_init_script("Object.defineProperty(window,'speechSynthesis',{get:()=>undefined});")
        await page.goto(base)
        await page.locator('#auto').uncheck()
        await page.locator('#view').select_option('ask')
        await page.get_by_role('button',name='Hear the cast').click()
        await page.wait_for_function("document.querySelector('#cast-recording').currentTime > 0.12 && !document.querySelector('#cast-recording').paused")
        assert 27 < await page.locator('#cast-recording').evaluate('(audio) => audio.duration') < 29
        assert await page.get_by_role('button',name='Pause cast audition').get_attribute('aria-pressed') == 'true'
        await page.get_by_role('button',name='Open receiver').click()
        assert await page.locator('#cast-recording').evaluate('(audio) => audio.paused')
        print('Cast audition played for real and yielded cleanly to the receiver.')
        await page.get_by_role('button',name='Loose cargo').click()
        await page.wait_for_function("document.querySelector('#audio-mode').textContent === 'Studio voice'")
        print('Cinder Quay:',await page.locator('#speaker').inner_text(),await page.locator('#line').inner_text())
        await page.get_by_role('button',name='South Strait').click()
        await page.get_by_role('button',name='Hot drive').click()
        await page.wait_for_function("document.querySelector('#audio-mode').textContent === 'Studio voice'")
        print('South Strait:',await page.locator('#speaker').inner_text(),await page.locator('#line').inner_text())
        for pack in ['quay','strait']:
            assert any(('/takes/studio/'+pack+'-') in u and status==200 for u,status in urls)
        urls.clear()
        await page.goto(base.rstrip('/') + '/examples/berth.html')
        await page.locator('#launch').click()
        await page.wait_for_selector('#captions p', timeout=12000)
        assert any('/takes/studio/quay-' in u and status == 200 for u,status in urls)
        print('Embedded docking trial:',await page.locator('#captions p').first.inner_text())
        assert not errors,errors
        print('The receiver fetched both studio banks and played them with device speech disabled.')
        await browser.close()
asyncio.run(main())
