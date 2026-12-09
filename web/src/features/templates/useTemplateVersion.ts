import { useQuery } from '@tanstack/react-query'
import { api } from '@/api'

/** One version with its files. Versions never change, so each is loaded once. */
export const useTemplateVersion = (id: string | null) =>
  useQuery({ queryKey: ['template-version', id], queryFn: () => api.templates.version(id ?? ''), enabled: id !== null, staleTime: Infinity })
