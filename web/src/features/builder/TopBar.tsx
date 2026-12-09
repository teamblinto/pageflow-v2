import type { ProjectDetail, Run } from '@pageflow/shared'
import { Link } from '@tanstack/react-router'
import { ChevronLeft, Ellipsis, History, LayoutTemplate, Monitor, Smartphone } from 'lucide-react'
import type { Ref } from 'react'
import { Button, IconButton } from '@/ui/Button'
import { Status } from '@/ui/Feedback'
import { Menu, type MenuItem } from '@/ui/Popover'
import { useIsMobile } from '@/lib/useMedia'
import css from './builder.module.css'
import { SizeSwitch, type PageSize } from './PageStage'
import { ProjectName } from './ProjectName'
import { ProjectStatus } from './projectStatus'

interface TopBarProps {
  project: ProjectDetail
  run: Run | null
  size: PageSize
  onSize: (size: PageSize) => void
  historyOpen: boolean
  historyButton: Ref<HTMLButtonElement>
  onHistory: () => void
  onRename: (name: string) => void
  onEditTemplate: () => void
  onPublish: () => void
}
export function TopBar({ project, run, size, onSize, historyOpen, historyButton, onHistory, onRename, onEditTemplate, onPublish }: TopBarProps) {
  const isMobile = useIsMobile()
  const progress = run?.progress
  const more: MenuItem[] = [
    ...(isMobile
      ? [
          { label: 'History', icon: <History size={16} aria-hidden />, onSelect: onHistory },
          { label: size === 'mobile' ? 'Show desktop size' : 'Show mobile size', icon: size === 'mobile' ? <Monitor size={16} aria-hidden /> : <Smartphone size={16} aria-hidden />, onSelect: () => onSize(size === 'mobile' ? 'desktop' : 'mobile') },
        ]
      : []),
    { label: 'Edit template for this project', hint: 'Other projects keep the original', icon: <LayoutTemplate size={16} aria-hidden />, disabled: run !== null || project.status === 'building', onSelect: onEditTemplate },
  ]
  return (
    <header className={css.top}>
      <div className={css.topStart}>
        <Link to="/" className={css.home} aria-label="Home" data-tip="Home"><ChevronLeft size={20} aria-hidden /></Link>
        <h1 className="sr-only">{project.name}</h1>
        <div className={css.title}>
          <ProjectName name={project.name} onRename={onRename} />
          <div className={css.status}>{progress ? <Status tone="accent" pulse>{progress.label}</Status> : run?.status === 'queued' ? <Status tone="accent">Waiting to start</Status> : <ProjectStatus project={project} short={isMobile} />}</div>
        </div>
      </div>
      {!isMobile && <SizeSwitch value={size} onChange={onSize} />}
      <div className={css.topEnd}>
        {!isMobile && (
          <Button ref={historyButton} variant="ghost" className={css.historyButton} icon={<History size={17} aria-hidden />} aria-expanded={historyOpen} onClick={onHistory}>
            <span>History</span>
          </Button>
        )}
        <Menu label="More" trigger={(props) => <IconButton {...props} label="More"><Ellipsis size={18} aria-hidden /></IconButton>} items={more} />
        <Button variant="primary" aria-haspopup="dialog" onClick={onPublish}>Publish</Button>
      </div>
      {progress && <div className={css.progress} role="progressbar" aria-label={progress.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.value * 100)} style={{ '--value': progress.value } as React.CSSProperties} />}
    </header>
  )
}
