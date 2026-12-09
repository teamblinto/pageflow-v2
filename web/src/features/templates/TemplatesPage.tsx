import type { TemplateSummary } from '@pageflow/shared'
import { Link, useNavigate } from '@tanstack/react-router'
import { Copy, Ellipsis, LayoutTemplate, Plus, SquarePen, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useTemplates } from '@/api/queries'
import { Page } from '@/app/Page'
import { plural } from '@/lib/format'
import { Button, IconButton } from '@/ui/Button'
import { EmptyState, Loaded, Skeleton } from '@/ui/Feedback'
import { Field, SearchInput, Select } from '@/ui/Field'
import { Menu } from '@/ui/Popover'
import { NewTemplateDialog } from './NewTemplateDialog'
import css from './templates.module.css'
import { TemplateThumbnail } from './TemplateThumbnail'
import { useTemplateActions } from './useTemplateActions'

export default function TemplatesPage() {
  const templates = useTemplates()
  const [creating, setCreating] = useState(false)
  const create = (
    <Button variant="primary" icon={<Plus size={16} aria-hidden />} onClick={() => setCreating(true)}>
      New template
    </Button>
  )
  return (
    <Page title="Templates" description="The designs your pages are built from. A project fills in its own content and leaves the design as it is." actions={templates.data?.length !== 0 && create}>
      <Loaded query={templates} loading={<LibrarySkeleton />}>
        {(all) =>
          all.length === 0 ? (
            <EmptyState icon={<LayoutTemplate size={28} aria-hidden />} title="No templates yet" action={create}>
              Start from a blank page or bring your own HTML, CSS and JavaScript.
            </EmptyState>
          ) : (
            <Library templates={all} />
          )
        }
      </Loaded>
      {creating && <NewTemplateDialog onClose={() => setCreating(false)} />}
    </Page>
  )
}

function Library({ templates }: { templates: TemplateSummary[] }) {
  const [text, setText] = useState('')
  const [category, setCategory] = useState('')
  // The card that held focus is gone after deleting.
  const actions = useTemplateActions(() => document.getElementById('main')?.focus())
  const categories = [...new Set(templates.map((t) => t.category))].sort()
  // The chosen category disappears when its last template does.
  const chosen = categories.includes(category) ? category : ''
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = templates.filter((t) => (!chosen || t.category === chosen) && words.every((w) => `${t.name} ${t.description} ${t.category}`.toLowerCase().includes(w)))
  const filtered = words.length > 0 || chosen !== ''
  return (
    <>
      <div className={css.filters}>
        <SearchInput label="Search templates" className={css.search} value={text} onChange={setText} />
        <Field label="Category" hideLabel>
          {(props) => (
            <Select {...props} value={chosen} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          )}
        </Field>
        <p role="status" className="sr-only">
          {filtered ? plural(shown.length, 'template') : ''}
        </p>
      </div>
      {shown.length === 0 ? (
        <EmptyState
          title="No templates match"
          action={
            <Button
              onClick={() => {
                setText('')
                setCategory('')
              }}
            >
              Show all templates
            </Button>
          }
        >
          Try another word or category.
        </EmptyState>
      ) : (
        <ul className={css.grid}>
          {shown.map((t) => (
            <TemplateCard key={t.id} template={t} onDuplicate={() => actions.duplicate(t)} onRemove={() => void actions.remove(t)} />
          ))}
        </ul>
      )}
    </>
  )
}

function TemplateCard({ template, onDuplicate, onRemove }: { template: TemplateSummary; onDuplicate: () => void; onRemove: () => void }) {
  const navigate = useNavigate()
  const { id, name, category, projectCount, latest, hasDraft } = template
  const usage = !latest ? 'Draft, not published yet' : projectCount ? `Used by ${plural(projectCount, 'project')}` : 'Not used yet'
  return (
    <li className={css.card}>
      <div className={css.cardImage}>
        <TemplateThumbnail template={template} />
      </div>
      <div className={css.cardText}>
        <h2>
          <Link to="/templates/$templateId" params={{ templateId: id }}>
            {name}
          </Link>
        </h2>
        <p>
          {category} · {usage}
          {latest && hasDraft && ' · Unpublished changes'}
        </p>
      </div>
      <Menu
        label={`Actions for ${name}`}
        trigger={(props) => (
          <IconButton {...props} label={`More for ${name}`} size="sm" className={css.cardMenu}>
            <Ellipsis size={18} aria-hidden />
          </IconButton>
        )}
        items={[
          { label: 'Edit code', icon: <SquarePen size={16} aria-hidden />, onSelect: () => void navigate({ to: '/templates/$templateId/edit', params: { templateId: id } }) },
          { label: 'Duplicate', icon: <Copy size={16} aria-hidden />, onSelect: onDuplicate },
          'separator',
          { label: 'Delete', icon: <Trash2 size={16} aria-hidden />, danger: true, onSelect: onRemove },
        ]}
      />
    </li>
  )
}

const LibrarySkeleton = () => (
  <>
    <div className={css.filters}>
      <Skeleton height="var(--control)" radius="var(--r-md)" className={css.search} />
      <Skeleton width="10rem" height="var(--control)" radius="var(--r-md)" />
    </div>
    <div className={css.grid}>
      {[0, 1, 2].map((i) => (
        <div key={i} className={css.card}>
          <div className={css.cardImage}>
            <Skeleton height="100%" radius={0} />
          </div>
          <div className={css.cardText}>
            <Skeleton width="8rem" />
            <Skeleton width="11rem" height="0.75rem" />
          </div>
        </div>
      ))}
    </div>
  </>
)
