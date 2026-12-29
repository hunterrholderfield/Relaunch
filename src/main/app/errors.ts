/** Turns anything thrown into one plain sentence that is safe to show. */
export function friendlyError(e: unknown): string {
  const err = e as (NodeJS.ErrnoException & { message?: string }) | undefined
  if (err && typeof err.code === 'string' && typeof err.syscall === 'string') {
    switch (err.code) {
      case 'ENOSPC': return 'Your disk is full. Free some space and try again.'
      case 'EACCES': case 'EPERM': case 'EROFS':
        return `Relaunch isn't allowed to use this file or folder${err.path ? `: ${err.path}` : ''}. Check its permissions, or close any program using it, and try again.`
      case 'ENOENT': return `A file or folder is missing${err.path ? `: ${err.path}` : ''}.`
      case 'EBUSY': return `A file is in use by another program${err.path ? `: ${err.path}` : ''}. Close it and try again.`
      case 'ENOTFOUND': case 'EAI_AGAIN': case 'ECONNREFUSED': case 'ECONNRESET': case 'ETIMEDOUT':
        return "Relaunch couldn't connect. Check your internet connection and try again."
    }
  }
  const msg = (err?.message ?? String(e ?? '')).trim()
  return msg || 'Something went wrong. Please try again.'
}
