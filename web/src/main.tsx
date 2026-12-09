import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { queryClient } from './api/queries'
import { router } from './router'
import './styles.css'
import { ConfirmProvider } from './ui/Dialog'
import { ToastProvider } from './ui/Toast'
import { Tooltips } from './ui/Tooltips'

const container = document.getElementById('root')
if (!container) throw new Error('Missing #root')
createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ConfirmProvider>
          <RouterProvider router={router} />
          <Tooltips />
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
)
