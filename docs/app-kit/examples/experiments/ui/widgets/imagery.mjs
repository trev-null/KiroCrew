// Experiments' imagery: the screenshots and figures an experiment saved, as
// thumbnails, a before-and-after slider and a full-size viewer.
import { useEffect, useState } from 'react'
import { Skeleton } from '@kirocrew/app-sdk/ui'
import { h, useImage } from './shared.mjs'

const ROLE_LABEL = { baseline: 'Before', variant: 'After', evidence: 'Evidence' }

/** One saved image, fetched through the app's API; a click opens it full size. */
export function Shot({ url, image, className = '', fit = 'cover', onOpen, label = true, aspect = '16 / 10' }) {
  const { src, failed } = useImage(url)
  const frame = `relative overflow-hidden rounded-lg border border-border bg-bg-hover ${className}`
  if (failed) {
    return h('div', { className: `${frame} flex items-center justify-center text-xs text-muted`, style: { aspectRatio: aspect } }, 'Image unavailable')
  }
  if (!src) return h('div', { className: frame, style: { aspectRatio: aspect } }, h(Skeleton, { className: 'w-full h-full' }))
  return h('button', {
    type: 'button',
    style: { aspectRatio: aspect },
    className: `${frame} block p-0 cursor-zoom-in`,
    onClick: onOpen ? () => onOpen(image) : undefined,
    title: image.caption || image.file,
  },
  h('img', { src, alt: image.caption || image.file, className: `w-full h-full ${fit === 'cover' ? 'object-cover' : 'object-contain'}`, draggable: false }),
  label && image.role !== 'evidence'
    ? h('span', { className: 'absolute top-1.5 left-1.5 rounded-full bg-black/80 text-white text-[10px] px-2 py-0.5' }, ROLE_LABEL[image.role])
    : null)
}

/** The baseline and variant screenshots stacked, with a handle that wipes between them. */
export function BeforeAfter({ before, after, urlFor, onOpen }) {
  const a = useImage(urlFor(before))
  const b = useImage(urlFor(after))
  const [split, setSplit] = useState(50)
  if (a.failed || b.failed) return null
  if (!a.src || !b.src) return h('div', { className: 'w-full', style: { aspectRatio: '16 / 10' } }, h(Skeleton, { className: 'w-full h-full rounded-lg' }))
  // Capped so a wide tab does not blow a screenshot up past its own size.
  return h('figure', { className: 'm-0 flex flex-col gap-2 w-full', style: { maxWidth: 960 } },
    // The labels sit above the picture, not on it, so they never cover the page.
    h('div', { className: 'flex items-center justify-between text-[11px] font-medium text-muted' },
      h('span', null, '◀ Before'),
      h('span', { className: 'text-[10px] font-normal' }, 'drag to compare'),
      h('span', null, 'After ▶')),
    h('div', { className: 'relative w-full overflow-hidden rounded-lg border border-border bg-bg-hover select-none', style: { aspectRatio: '16 / 10' } },
      h('img', { src: b.src, alt: after.caption || 'After', className: 'absolute inset-0 w-full h-full object-contain', draggable: false }),
      h('div', { className: 'absolute inset-0 overflow-hidden', style: { clipPath: `inset(0 ${100 - split}% 0 0)` } },
        h('img', { src: a.src, alt: before.caption || 'Before', className: 'absolute inset-0 w-full h-full object-contain', draggable: false })),
      h('div', { className: 'absolute top-0 bottom-0 pointer-events-none', style: { left: `${split}%`, width: 2, marginLeft: -1, background: 'var(--accent)' } }),
      h('input', {
        type: 'range', min: 0, max: 100, value: split,
        onChange: (e) => setSplit(Number(e.target.value)),
        'aria-label': 'Compare before and after',
        className: 'absolute inset-0 w-full h-full opacity-0',
        style: { cursor: 'ew-resize' },
      })),
    h('figcaption', { className: 'grid grid-cols-2 gap-3 text-xs text-muted' },
      h('button', { type: 'button', className: 'text-left bg-transparent border-0 p-0 cursor-pointer text-muted hover:text-text', onClick: () => onOpen(before) }, before.caption || 'Before'),
      h('button', { type: 'button', className: 'text-right bg-transparent border-0 p-0 cursor-pointer text-muted hover:text-text', onClick: () => onOpen(after) }, after.caption || 'After')))
}

/** A full-size view of one image over the page; Escape or a click closes it. */
export function Lightbox({ url, image, onClose }) {
  const { src } = useImage(url)
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return h('div', {
    className: 'fixed inset-0 z-50 bg-black/80 flex flex-col items-center justify-center gap-3 p-6',
    role: 'dialog', 'aria-modal': true, 'aria-label': image.caption || image.file,
    onClick: onClose,
  },
  src ? h('img', { src, alt: image.caption || image.file, className: 'max-w-full max-h-[80vh] object-contain rounded-lg' }) : h(Skeleton, { className: 'w-96 h-64' }),
  h('p', { className: 'text-sm text-white text-center' }, [ROLE_LABEL[image.role], image.caption].filter(Boolean).join(' · ')))
}

/** Every image of an experiment: a before-and-after slider when it has both, then the rest. */
export function Imagery({ experiment, urlFor }) {
  const [open, setOpen] = useState(null)
  const images = experiment.images || []
  if (images.length === 0) return null
  const before = images.find((i) => i.role === 'baseline')
  const after = images.find((i) => i.role === 'variant')
  const pair = before && after
  const rest = pair ? images.filter((i) => i !== before && i !== after) : images
  const url = (image) => urlFor(experiment, image.file)
  return h('div', { className: 'flex flex-col gap-3' },
    pair ? h(BeforeAfter, { before, after, urlFor: url, onOpen: setOpen }) : null,
    rest.length
      ? h('div', { className: 'grid gap-2', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 200px), 320px))' } },
        rest.map((image) => h('figure', { key: image.file, className: 'm-0 flex flex-col gap-1 min-w-0' },
          h(Shot, { url: url(image), image, onOpen: setOpen, className: 'w-full', fit: 'contain', label: true }),
          image.caption ? h('figcaption', { className: 'text-[11px] text-muted line-clamp-2' }, image.caption) : null)))
      : null,
    open ? h(Lightbox, { url: url(open), image: open, onClose: () => setOpen(null) }) : null)
}
