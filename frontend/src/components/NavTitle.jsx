import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'

// The iOS large title: once the page's big heading scrolls under the top edge, a translucent bar
// fades in carrying the same words in a small, centred title. Tapping it goes back to the top.
// It follows whatever `.hdr h1` the current view renders, so no view has to opt in.
export default function NavTitle() {
  const loc = useLocation()
  const [title, setTitle] = useState('')
  const [show, setShow] = useState(false)

  useEffect(() => {
    setShow(false)
    const root = document.getElementById('scroll')
    if (!root) return
    let io = null
    const attach = () => {
      const h = root.querySelector('#app .hdr h1')
      if (!h) return false
      io = new IntersectionObserver(([e]) => {
        const gone = !e.isIntersecting && e.boundingClientRect.top < 0
        if (gone) setTitle(h.textContent || '')
        setShow(gone)
      }, { root, threshold: 0, rootMargin: '-44px 0px 0px 0px' })
      io.observe(h)
      return true
    }
    // the view may render its header after data arrives, so wait for it when it is not there yet
    let mo = null
    if (!attach()) {
      mo = new MutationObserver(() => { if (attach()) mo.disconnect() })
      mo.observe(root, { childList: true, subtree: true })
    }
    return () => { io?.disconnect(); mo?.disconnect() }
  }, [loc.pathname])

  return <div id="navtitle" className={show ? 'on' : ''} aria-hidden={!show}
    onClick={() => document.getElementById('scroll')?.scrollTo({ top: 0, behavior: 'smooth' })}>
    <span>{title}</span>
  </div>
}
