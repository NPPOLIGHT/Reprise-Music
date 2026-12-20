"""Local tracks for interaction tests. Production contains no test songs."""
from pathlib import Path
from playwright.sync_api import expect
from hashlib import sha256

ROOT = Path(__file__).resolve().parents[1]
SONGS = [('潮汐之外','tide'), ('玻璃花房','glass'), ('凌晨快车','metro')]
def tracks():
    return [dict(name=title+'.mp3', mimeType='audio/mpeg', buffer=(ROOT/'assets'/(name+'.mp3')).read_bytes()) for title,name in SONGS]

def seed(page):
    page.locator('#dock[aria-busy=false]').wait_for()
    data=tracks()
    page.locator('#files').set_input_files(data)
    expect(page.locator('#songs li.current')).to_have_attribute('data-id','reprise.v1.'+sha256(data[0]['buffer']).hexdigest(),timeout=15000)
    page.locator('#dock[aria-busy=false]').wait_for()

def main_menu(page):
    if not page.locator('#leftRail').is_visible():
        page.locator('#toggleLeft').click()
    page.locator('#mainMenu').wait_for()
