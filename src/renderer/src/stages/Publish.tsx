import { useState } from 'react'
import { ArrowRight, Eye, FileDown, FolderArchive, Globe } from 'lucide-react'
import type { Deployment, HostKind } from '../../../shared/types'
import { api } from '../api'
import { HOST_NAME, LINKS, ago, domainOf, duration, runningStage, useNow } from '../lib'
import { TokenForm } from '../screens/EngineSetup'
import { Button, CopyButton, LinkOut, LoadError, Note, Spinner, Toggle, useAction, useLoad, useToast } from '../ui'
import { Blank, StageHead, notReached } from './frame'
import type { StageProps } from './frame'

const HOSTS: { kind: HostKind; text: string }[] = [
  { kind: 'vercel', text: 'Stays online in your Vercel account. Can go live on the real domain.' },
  { kind: 'netlify', text: 'Stays online in your Netlify account. Can go live on the real domain.' },
  { kind: 'cloudflare-temp', text: 'No account needed. The link lasts about an hour. Publishing this way accepts Cloudflare\'s terms of service.' }
]
export function PublishStage({ ws, nav }: StageProps) {
  const { project: p } = ws, d = p.deployment, live = d?.preview === false, toast = useToast()
  const now = useNow(1000, !!d?.expiresAt), expired = !!d?.expiresAt && Date.parse(d.expiresAt) <= now
  const [host, setHost] = useState<HostKind>(d?.host ?? nav.settings.defaultHost), [ribbon, setRibbon] = useState(true), [proposal, setProposal] = useState(d ? !!d.proposalUrl : true)
  const hosts = useLoad(() => api.publish.hosts(), [nav.settings.secrets.vercel, nav.settings.secrets.netlify, nav.settings.npxFound]), deploy = useAction(), zip = useAction(), prop = useAction()
  const publishing = deploy.busy || p.stages.publish.status === 'running', running = runningStage(p), otherWork = (!!running && running !== 'publish') || !!ws.revising
  if (!p.currentVersion) return <Blank title="There is nothing to publish yet" text={notReached('publish')}><Button kind="primary" onClick={() => ws.go(running ?? (p.stages.plan.status === 'done' ? 'plan' : 'build'))}>{running ? 'See progress' : p.stages.plan.status === 'done' ? 'Go to the plan' : 'Go to build'}</Button></Blank>

  const info = hosts.data?.find(h => h.kind === host), stale = d && d.versionId !== p.currentVersion
  const publish = (kind: HostKind) => deploy.run(async () => { const next = await api.publish.deploy(p.id, { host: kind, includeProposal: proposal, ribbon: live && kind === d?.host ? false : ribbon }); ws.set(s => s.project ? { project: { ...s.project, deployment: next } } : {}); toast('Published') })
  const save = (act: typeof zip, fn: (id: string) => Promise<string | null>) => act.run(async () => { const path = await fn(p.id); if (path) toast(`Saved to ${path}`) })
  const failed = deploy.error ?? (!publishing && p.stages.publish.status === 'error' ? p.stages.publish.error ?? 'Publishing did not finish.' : undefined)
  const canRepublish = hosts.data?.find(h => h.kind === d?.host)?.ready
  return <div className="flow narrow">
    <StageHead title={live ? 'The new website is live' : d && !expired ? 'The preview is online' : 'Publish a preview'} sub={d ? undefined : 'Gives you a link to send to the business. Search engines are told not to list it.'}>{d && !expired && !live && d.host !== 'cloudflare-temp' && <Button kind="primary" onClick={() => ws.go('golive')}>Go live<ArrowRight size={16} aria-hidden /></Button>}</StageHead>
    {d && <Result d={d} expired={expired} now={now} />}
    {stale && !publishing && !expired && <Note kind="warn" title="The website has changed since you published" action={<Button kind="primary" busy={publishing} disabled={otherWork || !canRepublish} onClick={() => publish(d.host)}>Publish the new version</Button>}>{live ? 'Visitors still see the earlier version.' : 'The link still shows the earlier version.'}</Note>}
    {publishing && <div className="publishing"><Note title={`Publishing to ${HOST_NAME[host]}`}>{ws.log.at(-1)?.stage === 'publish' ? ws.log.at(-1)!.message : 'Uploading the website'}</Note><div className="sweep" aria-hidden><i /></div></div>}
    {failed && <Note kind="error" title="Publishing did not finish" action={<Button disabled={!info?.ready || otherWork} onClick={() => publish(host)}>Try again</Button>}>{failed}</Note>}

    <section aria-labelledby="where-h"><h2 id="where-h">{d ? 'Publish again or somewhere else' : 'Where to put it'}</h2>
      {hosts.error ? <LoadError error={hosts.error} retry={hosts.reload} /> : !hosts.data ? <Spinner label="Checking hosts" /> : <fieldset className="hosts" disabled={publishing}><legend className="sr">Host</legend>
        {HOSTS.map(h => { const s = hosts.data!.find(x => x.kind === h.kind), token = h.kind !== 'cloudflare-temp' && !nav.settings.secrets[h.kind]; return <div key={h.kind} className="host"><label>
          <input type="radio" name="host" checked={host === h.kind} onChange={() => setHost(h.kind)} /><span className="host-name">{HOST_NAME[h.kind]}</span><span className={s?.ready ? 'chip chip-ok' : 'chip'}>{s?.ready ? 'Ready' : token ? 'Needs a token' : 'Not ready'}</span><span className="host-text">{h.text}</span></label>
          {host === h.kind && s && !s.ready && <div className="host-setup">{h.kind === 'cloudflare-temp'
            ? <><p>{s.reason ?? 'This needs Node.js on your computer.'}</p><div className="row"><Button onClick={() => { void api.settings.get().then(nav.setSettings); hosts.reload() }}>Check again</Button><LinkOut href={LINKS.node}>Get Node.js</LinkOut></div></>
            : <>{!token && s.reason && <p>{s.reason}</p>}<TokenForm label={`Paste a ${HOST_NAME[h.kind]} token`} onSave={async v => nav.setSettings(await api.settings.setSecret(h.kind as 'vercel' | 'netlify', v))}><LinkOut href={h.kind === 'vercel' ? LINKS.vercelTokens : LINKS.netlifyTokens}>Create a token at {HOST_NAME[h.kind]}</LinkOut></TokenForm></>}</div>}
          {host === h.kind && s?.ready && s.reason && <div className="host-setup"><p>{s.reason}</p></div>}
        </div> })}</fieldset>}
      <div className="publish-options">
        {!live && <Toggle label="Show a concept ribbon" hint="A small strip on every page says this is a proposal, not the official site." checked={ribbon} onChange={setRibbon} disabled={publishing} />}
        <Toggle label="Include a proposal page" hint="A before and after page to send to the business, signed with your details." checked={proposal} onChange={setProposal} disabled={publishing} />
        {proposal && !nav.settings.agency.name && !nav.settings.agency.email && <Note action={<Button onClick={nav.openSettings}>Add your details</Button>}>The proposal page has no name or contact details on it yet.</Note>}
      </div>
      <div className="row"><Button kind={d && !expired ? 'plain' : 'primary'} big icon={Globe} busy={publishing} disabled={!info?.ready || otherWork} onClick={() => publish(host)}>{publishing ? 'Publishing' : d ? 'Publish again' : 'Publish preview'}</Button>{otherWork && <p className="hint">Available when Claude has finished working.</p>}</div>
    </section>
    <section aria-labelledby="files-h"><h2 id="files-h">Take it with you</h2>
      <div className="row"><Button icon={FolderArchive} busy={zip.busy} onClick={() => save(zip, api.publish.exportZip)}>Export website as zip</Button><Button icon={FileDown} busy={prop.busy} onClick={() => save(prop, api.publish.exportProposal)}>Export proposal page</Button></div>
      {(zip.error ?? prop.error) && <Note kind="error">{zip.error ?? prop.error}</Note>}
    </section>
  </div>
}

function LinkRow({ label, url }: { label: string; url: string }) {
  return <div className="link-row"><span className="label">{label}</span><LinkOut href={url}>{url.replace(/^https:\/\//, '').replace(/\/$/, '')}</LinkOut><CopyButton text={url}>Copy link</CopyButton></div>
}
function Result({ d, expired, now }: { d: Deployment; expired: boolean; now: number }) {
  const [claim, setClaim] = useState(false), left = d.expiresAt ? Date.parse(d.expiresAt) - now : 0
  if (expired) return <Note kind="warn" title="The temporary link has expired">Publish again to get a new one, or choose a host that stays online.</Note>
  return <div className="result crop">
    <LinkRow label={d.preview ? 'Preview' : 'Website'} url={d.url} />
    {d.proposalUrl && <LinkRow label="Proposal" url={d.proposalUrl} />}
    <p className="result-foot"><span>{HOST_NAME[d.host]}, published {ago(d.publishedAt, now)}</span>{d.expiresAt && <span className={left < 600_000 ? 'soon num' : 'num'}>Expires in {duration(left)}</span>}</p>
    {d.claimUrl && <div className="claim"><h3>Keep this site for longer</h3><p>The claim link moves {domainOf(d.url)} into a Cloudflare account so it does not expire. Whoever opens it first owns the site, so do not send it to anyone you would not hand the site to.</p>
      {claim ? <div className="link-row"><code>{d.claimUrl}</code><CopyButton text={d.claimUrl}>Copy claim link</CopyButton></div> : <Button icon={Eye} onClick={() => setClaim(true)}>Show claim link</Button>}</div>}
  </div>
}
