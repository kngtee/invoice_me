'use client'

/**
 * The one interactive thing on the print page.
 *
 * Split out so the sheet itself can stay a server component: an inline `onClick` is
 * not allowed there, and putting `'use client'` on the whole document would ship a
 * React bundle to a printer. This is the smallest client boundary that works.
 */
export default function PrintButton() {
  return (
    <button type="button" className="oc-btn" onClick={() => window.print()}>
      Print / Save as PDF
    </button>
  )
}