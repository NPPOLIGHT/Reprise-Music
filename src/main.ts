import './theme.ts'
import './star-ribbon.ts'
import './scenery.ts'
import './app.ts'
import './window-frame.ts'
import {homeSwipe} from './home-swipe.ts'
import {bottomSheets} from './bottom-sheets.ts'

homeSwipe()
bottomSheets()

document.documentElement.removeAttribute('data-preparing')
