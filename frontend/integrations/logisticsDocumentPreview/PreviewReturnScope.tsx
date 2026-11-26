import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { PreviewReturnContext } from './previewReturnContext'

type ScrollPosition = { element: HTMLElement; top: number; left: number }
type EditorPosition = { editor: HTMLElement; scroll: ScrollPosition[] }
type ReturnPosition = EditorPosition & {
  selection: { start: number; end: number; direction: 'forward' | 'backward' | 'none' } | null
}

function scrollPositions(editor: HTMLElement): ScrollPosition[] {
  const positions: ScrollPosition[] = []
  for (let element: HTMLElement | null = editor; element; element = element.parentElement) {
    positions.push({ element, top: element.scrollTop, left: element.scrollLeft })
  }
  return positions
}

// Imperative DOM operation; the saved snapshot and its numeric values stay unchanged.
function restoreScrollPositions(positions: ScrollPosition[]) {
  for (const { element, top, left } of positions) {
    if (element.isConnected) {
      element.scrollTop = top
      element.scrollLeft = left
    }
  }
}

/** FormDesk editing context only; the shared surface still owns focus trapping. */
export function PreviewReturnScope({ children }: { children: ReactNode }) {
  const scopeRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<EditorPosition | null>(null)
  const positionRef = useRef<ReturnPosition | null>(null)
  const focusFrameRef = useRef(0)
  const scrollFrameRef = useRef(0)
  useEffect(() => {
    const captureVisibleScroll = () => {
      cancelAnimationFrame(scrollFrameRef.current)
      scrollFrameRef.current = requestAnimationFrame(() => {
        const editor = editorRef.current?.editor
        if (positionRef.current || !editor || document.activeElement !== editor || !scopeRef.current?.contains(editor)) return
        const rect = editor.getBoundingClientRect()
        // Remember adjustments made while editing, not the later trip to an off-screen preview button.
        if (rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.left >= 0
          && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth) {
          editorRef.current = { editor, scroll: scrollPositions(editor) }
        }
      })
    }
    window.addEventListener('scroll', captureVisibleScroll, true)
    return () => {
      window.removeEventListener('scroll', captureVisibleScroll, true)
      cancelAnimationFrame(focusFrameRef.current)
      cancelAnimationFrame(scrollFrameRef.current)
    }
  }, [])

  function rememberEditor(target: EventTarget, afterFocus = false) {
    if (positionRef.current || !(target instanceof HTMLElement) || target.closest('.draft-preview, [role="dialog"]')) return
    if (!target.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, [role="combobox"]')) return
    cancelAnimationFrame(focusFrameRef.current)
    editorRef.current = { editor: target, scroll: scrollPositions(target) }
    if (afterFocus) {
      // Keyboard focus may scroll after its event. Capture the settled editing viewport.
      focusFrameRef.current = requestAnimationFrame(() => {
        if (!positionRef.current && document.activeElement === target && scopeRef.current?.contains(target)) {
          editorRef.current = { editor: target, scroll: scrollPositions(target) }
        }
      })
    }
  }

  const value = useMemo(() => ({
    prepare() {
      cancelAnimationFrame(focusFrameRef.current)
      cancelAnimationFrame(scrollFrameRef.current)
      const previous = editorRef.current
      positionRef.current = null
      if (!previous?.editor.isConnected || !scopeRef.current?.contains(previous.editor)) return
      const { editor } = previous
      const isText = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement
      const selection = isText && editor.selectionStart !== null && editor.selectionEnd !== null
        ? { start: editor.selectionStart, end: editor.selectionEnd, direction: editor.selectionDirection ?? 'none' }
        : null
      const scroll = previous.scroll.map(position => position.element === editor
        ? { element: editor, top: editor.scrollTop, left: editor.scrollLeft } : position)
      // Freeze before focus so opening the preview cannot replace the last editing viewport.
      positionRef.current = { editor, scroll, selection }
      editor.focus({ preventScroll: true })
    },
    restore() {
      const position = positionRef.current
      if (!position?.editor.isConnected || !scopeRef.current?.contains(position.editor)) {
        positionRef.current = null
        return
      }
      position.editor.focus({ preventScroll: true })
      if (position.selection && (position.editor instanceof HTMLInputElement || position.editor instanceof HTMLTextAreaElement)) {
        const { start, end, direction } = position.selection
        position.editor.setSelectionRange(start, end, direction)
      }
      // Run after shared focus cleanup; keep capture frozen until all scrolling is restored.
      restoreScrollPositions(position.scroll)
      positionRef.current = null
    },
  }), [])

  return (
    <PreviewReturnContext.Provider value={value}>
      <div className="draft-layout" ref={scopeRef}
        onFocusCapture={(event) => rememberEditor(event.target, true)}
        onInputCapture={(event) => rememberEditor(event.target)}>
        {children}
      </div>
    </PreviewReturnContext.Provider>
  )
}
