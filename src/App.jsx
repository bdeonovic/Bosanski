import { useEffect, useMemo, useRef, useState } from 'react'
import ePub from 'epubjs'

const HIGHLIGHTS_KEY = 'epub-highlights-v1'
const PROGRESS_KEY = 'epub-progress-v1'

const safeRead = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback
  } catch {
    return fallback
  }
}

const parseRangeCfi = (rangeCfi) => {
  const match = /^epubcfi\((.*)\)$/.exec(rangeCfi || '')
  if (!match) return { base: null, cfiStart: rangeCfi, cfiEnd: rangeCfi }
  const parts = match[1].split(',')
  if (parts.length < 3) return { base: null, cfiStart: rangeCfi, cfiEnd: rangeCfi }
  const [base, start, end] = parts
  return { base, cfiStart: start, cfiEnd: end }
}

const composeRangeCfi = (highlight) => {
  if (highlight.cfiStart?.startsWith('epubcfi(')) return highlight.cfiStart
  if (highlight.cfiStart && highlight.cfiEnd && highlight.cfiBase) {
    return `epubcfi(${highlight.cfiBase},${highlight.cfiStart},${highlight.cfiEnd})`
  }
  return highlight.cfiStart
}

const makeBookId = async (file, book) => {
  const metadata = await book.loaded.metadata.catch(() => ({}))
  const identifier = metadata?.identifier || 'unknown'
  return `${identifier}::${file.name}::${file.size}::${file.lastModified}`
}

function App() {
  const viewerRef = useRef(null)
  const bookRef = useRef(null)
  const renditionRef = useRef(null)

  const [bookId, setBookId] = useState('')
  const [toc, setToc] = useState([])
  const [progress, setProgress] = useState({ spineItem: '', cfi: '' })
  const [highlights, setHighlights] = useState(() => safeRead(HIGHLIGHTS_KEY, {}))
  const [anchorWarnings, setAnchorWarnings] = useState([])

  const currentHighlights = useMemo(() => (bookId ? highlights[bookId] || [] : []), [bookId, highlights])

  const persistHighlights = (next) => {
    setHighlights(next)
    localStorage.setItem(HIGHLIGHTS_KEY, JSON.stringify(next))
  }

  const persistProgress = (nextProgress) => {
    const all = safeRead(PROGRESS_KEY, {})
    if (!bookId) return
    const next = { ...all, [bookId]: nextProgress }
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(next))
  }

  const loadBook = async (file) => {
    const buffer = await file.arrayBuffer()

    renditionRef.current?.destroy()
    bookRef.current?.destroy()
    setAnchorWarnings([])

    const book = ePub(buffer)
    bookRef.current = book

    const nextBookId = await makeBookId(file, book)
    setBookId(nextBookId)

    const rendition = book.renderTo(viewerRef.current, {
      width: '100%',
      height: '100%',
      flow: 'paginated',
    })
    renditionRef.current = rendition

    const nav = await book.loaded.navigation
    setToc(nav?.toc || [])

    rendition.on('relocated', (location) => {
      const nextProgress = {
        spineItem: location?.start?.href || '',
        cfi: location?.start?.cfi || '',
      }
      setProgress(nextProgress)
      persistProgress(nextProgress)
    })

    rendition.on('selected', async (cfiRange, contents) => {
      const selection = contents.window.getSelection()
      const surfaceText = selection?.toString()?.trim() || ''
      const contextSentence = selection?.anchorNode?.textContent?.trim() || surfaceText
      const { base, cfiStart, cfiEnd } = parseRangeCfi(cfiRange)
      if (!surfaceText) return

      const payload = {
        bookId: nextBookId,
        chapterRef: rendition.currentLocation()?.start?.href || '',
        cfiBase: base,
        cfiStart,
        cfiEnd,
        surfaceText,
        contextSentence,
        createdAt: new Date().toISOString(),
      }

      const existing = safeRead(HIGHLIGHTS_KEY, {})
      const next = {
        ...existing,
        [nextBookId]: [...(existing[nextBookId] || []), payload],
      }
      persistHighlights(next)

      rendition.annotations.add('highlight', cfiRange, { fill: '#ffc857', 'fill-opacity': '0.4' }, () => {}, 'persisted-highlight')
    })

    await rendition.display()

    const savedProgress = safeRead(PROGRESS_KEY, {})[nextBookId]
    if (savedProgress?.cfi) {
      await rendition.display(savedProgress.cfi)
    }

    const savedHighlights = safeRead(HIGHLIGHTS_KEY, {})[nextBookId] || []
    const failures = []

    savedHighlights.forEach((entry) => {
      const rangeCfi = composeRangeCfi(entry)
      try {
        rendition.annotations.add('highlight', rangeCfi, { fill: '#ffc857', 'fill-opacity': '0.4' }, () => {}, 'persisted-highlight')
      } catch {
        failures.push(entry)
      }
    })
    setAnchorWarnings(failures)
  }

  useEffect(() => {
    return () => {
      renditionRef.current?.destroy()
      bookRef.current?.destroy()
    }
  }, [])

  return (
    <div className="app">
      <aside className="pane reader-pane">
        <header>
          <h2>Reader</h2>
          <input
            type="file"
            accept=".epub"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) loadBook(file)
            }}
          />
        </header>

        <div className="toolbar">
          <button onClick={() => renditionRef.current?.prev()}>Previous</button>
          <button onClick={() => renditionRef.current?.next()}>Next</button>
          <select onChange={(event) => renditionRef.current?.display(event.target.value)} defaultValue="">
            <option value="" disabled>
              Jump to chapter
            </option>
            {toc.map((chapter) => (
              <option key={chapter.href} value={chapter.href}>
                {chapter.label}
              </option>
            ))}
          </select>
        </div>

        <div className="progress">
          <p><strong>Book ID:</strong> {bookId || 'Not loaded'}</p>
          <p><strong>Spine item:</strong> {progress.spineItem || '-'}</p>
          <p><strong>CFI:</strong> {progress.cfi || '-'}</p>
        </div>

        <div ref={viewerRef} className="viewer" />
      </aside>

      <section className="pane review-pane">
        <header>
          <h2>Review</h2>
          <p>{currentHighlights.length} highlight(s)</p>
        </header>

        {anchorWarnings.length > 0 && (
          <div className="warning">
            <strong>Some highlights could not be anchored.</strong>
            <p>
              The book content appears to have changed, so some saved CFI ranges no longer map cleanly.
            </p>
          </div>
        )}

        <ul className="highlight-list">
          {currentHighlights.map((item, index) => (
            <li key={`${item.cfiStart}-${item.createdAt}-${index}`}>
              <p className="surface">“{item.surfaceText}”</p>
              <p className="meta">chapterRef: {item.chapterRef}</p>
              <p className="meta">cfiStart: {item.cfiStart}</p>
              <p className="meta">cfiEnd: {item.cfiEnd}</p>
              <p className="meta">createdAt: {item.createdAt}</p>
            </li>
          ))}
          {currentHighlights.length === 0 && <li>No highlights yet. Select text in the reader.</li>}
        </ul>
      </section>
    </div>
  )
}

export default App
