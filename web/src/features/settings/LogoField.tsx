import type { Workspace } from '@pageflow/shared'
import { ImageUp } from 'lucide-react'
import { useRef, useState } from 'react'
import { api } from '@/api'
import { keys, queryClient, useAction } from '@/api/queries'
import { WorkspaceLogo } from '@/app/Logo'
import { IMAGE_TYPES, imageProblem, MAX_IMAGE_LABEL } from '@/lib/images'
import { Button } from '@/ui/Button'
import { useToast } from '@/ui/Toast'
import css from './settings.module.css'

/** Saves at once, apart from the form below it. */
export function LogoField({ logo }: { logo: string | null }) {
  const input = useRef<HTMLInputElement>(null)
  const choose = useRef<HTMLButtonElement>(null)
  const toast = useToast()
  const [problem, setProblem] = useState<string | null>(null)
  const options = {
    onSuccess: (saved: Workspace) => void queryClient.setQueryData(keys.workspace, saved),
    onError: (error: Error) => {
      setProblem(error.message)
      return true
    },
  }
  const upload = useAction(async (file: File) => api.workspace.update({ logo: (await api.media.upload(file)).url }), { ...options, success: 'Logo saved' })
  const restore = useAction((before: string) => api.workspace.update({ logo: before }), options)
  const remove = useAction((_before: string) => api.workspace.update({ logo: null }), {
    ...options,
    onSuccess: (saved, before) => {
      options.onSuccess(saved)
      // The button that had focus is gone.
      choose.current?.focus()
      toast({ message: 'Logo removed', action: { label: 'Undo', onClick: () => restore.mutate(before) } })
    },
  })
  const busy = upload.isPending || remove.isPending || restore.isPending
  return (
    <fieldset className={css.logo}>
      <legend>Logo</legend>
      <div className={css.logoRow}>
        <span className={css.logoPicture}>
          <WorkspaceLogo src={logo} size={40} />
        </span>
        <Button ref={choose} icon={<ImageUp size={16} aria-hidden />} loading={upload.isPending} onClick={() => !busy && input.current?.click()}>
          {upload.isPending ? 'Uploading' : logo ? 'Change logo' : 'Upload logo'}
        </Button>
        {logo && (
          <Button
            variant="ghost"
            aria-label="Remove logo"
            loading={remove.isPending}
            onClick={() => {
              if (busy) return
              setProblem(null)
              remove.mutate(logo)
            }}
          >
            Remove
          </Button>
        )}
        <input
          ref={input}
          type="file"
          hidden
          aria-label="Logo file"
          accept={IMAGE_TYPES.join(',')}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file) return
            const refused = imageProblem(file)
            setProblem(refused)
            if (!refused) upload.mutate(file)
          }}
        />
      </div>
      {problem ? (
        <p role="alert" className={css.logoProblem}>
          {problem}
        </p>
      ) : (
        <p className={css.rowText}>PNG, JPG, WebP, GIF or AVIF, up to {MAX_IMAGE_LABEL}. Clients see it on your forms, and people you invite see it too.</p>
      )}
    </fieldset>
  )
}
