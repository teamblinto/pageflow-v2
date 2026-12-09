import type { SlotManifest, StyleVariable } from '@pageflow/shared'
import { describeLimit, groupContent } from './describe'
import css from './detail.module.css'

/** What a project can change in this version, in page order. */
export function EditableContent({ manifest, loading }: { manifest: SlotManifest; /** This is still the list of another version. */ loading: boolean }) {
  return (
    <section aria-labelledby="editable" className={css.editable}>
      <header>
        <h2 id="editable">Editable content</h2>
        <p>Projects can change these. The rest of the design stays as it is.</p>
      </header>
      <div className={css.groups} aria-busy={loading}>
        {groupContent(manifest).map((group) => (
          <section key={group.key} className={css.group}>
            <h3>
              {group.label}
              {group.optional && <span> Can be hidden</span>}
            </h3>
            <dl>
              {group.slots.map((def) => (
                <div key={def.key}>
                  <dt>{def.label}</dt>
                  <dd>{describeLimit(def)}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        {manifest.variables.length > 0 && (
          <section className={css.group}>
            <h3>Style</h3>
            <dl>
              {manifest.variables.map((v) => (
                <div key={v.name}>
                  <dt>{v.label}</dt>
                  <dd>
                    <Options variable={v} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </div>
    </section>
  )
}

const Options = ({ variable: { type, options, default: initial } }: { variable: StyleVariable }) => (
  <ul className={css.options}>
    {(options.length ? options : [initial]).map((value) => (
      <li key={value}>
        {type === 'color' && <span className={css.swatch} style={{ background: value }} aria-hidden />}
        {value}
      </li>
    ))}
  </ul>
)
