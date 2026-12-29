import { createRoot } from 'react-dom/client'
import { App } from './App'
import { connect } from './api'
import { Feedback } from './ui'

if (/Macintosh/.test(navigator.userAgent)) document.documentElement.classList.add('mac')
const root = createRoot(document.getElementById('root')!)
void connect().then(ok => root.render(ok
  ? <Feedback><App /></Feedback>
  : <main className="boot-fail"><h1>Relaunch could not start</h1><p>Close the window and open the app again. If this keeps happening, reinstall Relaunch.</p></main>))
