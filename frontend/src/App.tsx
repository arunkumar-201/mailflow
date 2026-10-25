
import { GoogleLogin, googleLogout } from '@react-oauth/google'

import { useEffect, useMemo, useRef, useState } from 'react'

import {
  AlignLeft,
  Archive,
  ArrowLeft,
  Bold,
  ChevronDown,
  Clock3,
  FileText,
  Filter,
  Inbox,
  Italic,
  List,
  ListOrdered,
  LogOut,
  Menu,
  Paperclip,
  Plus,
  Search,
  Send,
  Settings2,
  Star,
  Strikethrough,
  Trash2,
  Upload,
  Underline,
  AlertCircle,
  RefreshCw,
} from 'lucide-react'

import './App.css'



const API_BASE = `${import.meta.env.VITE_API_URL}/api`



type EmailRecord = {
  id: string

  recipient: string

  subject?: string

  body?: string

  campaign?: {
    subject?: string
    body?: string
  }

  scheduledAt?: string

  sentAt?: string

  status: string

  errorMessage?: string

}



type Campaign = {

  id: string

  subject: string

  status: string

  createdAt?: string

}



type GoogleUser = {

  name: string

  email: string

  picture: string

  sub: string

}



type Page = 'scheduled' | 'sent' | 'campaigns'



function getErrorMessage(error: unknown) {

  return error instanceof Error ? error.message : 'Something went wrong.'

}



function extractRecords(data: unknown): EmailRecord[] {

  if (Array.isArray(data)) return data as EmailRecord[]



  if (data && typeof data === 'object') {

    const result = data as Record<string, unknown>



    for (const key of ['emails', 'data', 'results']) {

      if (Array.isArray(result[key])) return result[key] as EmailRecord[]

    }

  }
  return []

}

function formatDate(value?: string) {

  if (!value) return '—'



  const date = new Date(value)

  if (Number.isNaN(date.getTime())) return value



  return date.toLocaleString([], {

    dateStyle: 'medium',

    timeStyle: 'short',

  })

}

function getEmailSubject(email: EmailRecord) {
  return email.subject || email.campaign?.subject || '(no subject)'
}



function parseRecipients(text: string) {

  const candidates = text

    .split(/[\s,;]+/)

    .map((item) => item.trim())

    .filter(Boolean)



  const valid = candidates.filter((email) =>

    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),

  )



  return [...new Set(valid)]

}



function App() {

  const [page, setPage] = useState<Page>('scheduled')

  const [scheduled, setScheduled] = useState<EmailRecord[]>([])

  const [sent, setSent] = useState<EmailRecord[]>([])

  const [campaigns, setCampaigns] = useState<Campaign[]>([])

  const [totalCampaigns, setTotalCampaigns] = useState(0)

  const [loading, setLoading] = useState(true)

  const [error, setError] = useState('')

  const [composeOpen, setComposeOpen] = useState(false)
  const [selectedEmail, setSelectedEmail] = useState<EmailRecord | null>(null)
  const [schedulePanelOpen, setSchedulePanelOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [failedOnly, setFailedOnly] = useState(false)

  const [submitting, setSubmitting] = useState(false)

  const [notice, setNotice] = useState('')

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)



  const [subject, setSubject] = useState('')

  const [body, setBody] = useState('')

  const [recipientText, setRecipientText] = useState('')

  const [startAt, setStartAt] = useState('')

  const [delaySeconds, setDelaySeconds] = useState('60')

  const [hourlyLimit, setHourlyLimit] = useState('100')

  const [fileName, setFileName] = useState('')

  const fileInput = useRef<HTMLInputElement>(null)

  const [user, setUser] = useState<GoogleUser | null>(null)

  const [authError, setAuthError] = useState('')
  const [loginEmail, setLoginEmail] = useState('')
  const [loginPassword, setLoginPassword] = useState('')

  const [googleCredential, setGoogleCredential] = useState<string | null>(null);

  const recipients = useMemo(

    () => parseRecipients(recipientText),

    [recipientText],

  )





async function request<T>(

  path: string,

  options?: RequestInit,

): Promise<T> {

  const headers = new Headers(options?.headers);



  headers.set('Content-Type', 'application/json');



  if (googleCredential) {

    headers.set('Authorization', `Bearer ${googleCredential}`);

  }



  const response = await fetch(`${API_BASE}${path}`, {

    ...options,

    headers,

  });



  const data = await response.json().catch(() => null);



  if (!response.ok) {

    throw new Error(

      data?.error || `Request failed with status ${response.status}`,

    );

  }



  return data as T;

}

  // async function testPauseCampaign() {
  //   try {
  //     const result = await request(
  //       '/campaigns/cmvma8tg40000tljgwd7cutnv/pause',
  //       { method: 'PATCH' },
  //     )
  //     console.log('Pause campaign result:', result)
  //     alert('Pause request succeeded. Check the browser console.')
  //   } catch (error) {
  //     console.error('Pause campaign failed:', error)
  //     alert(error instanceof Error ? error.message : 'Pause campaign failed')
  //   }
  // }


// async function testResumeCampaign() {
//   try {
//     const result = await request(
//       '/campaigns/cmvma8tg40000tljgwd7cutnv/resume',
//       { method: 'PATCH' },
//     )

//     console.log('Resume campaign result:', result)
//     alert('Resume request succeeded. Check the browser console.')
//   } catch (error) {
//     console.error('Resume campaign failed:', error)
//     alert(
//       error instanceof Error
//         ? error.message
//         : 'Resume campaign failed',
//     )
//   }
// }



// async function testCancelCampaign() {
//   try {
//     const result = await request(
//       '/campaigns/cmvma8tg40000tljgwd7cutnv/cancel',
//       { method: 'PATCH' },
//     )

//     console.log('Cancel campaign result:', result)
//     alert('Cancel request succeeded. Check the browser console.')
//   } catch (error) {
//     console.error('Cancel campaign failed:', error)
//     alert(
//       error instanceof Error
//         ? error.message
//         : 'Cancel campaign failed',
//     )
//   }
// }

async function updateCampaignStatus(
  campaignId: string,
  action: 'pause' | 'resume' | 'cancel',
) {
  try {
    const result = await request<{ message: string; status?: string }>(
      `/campaigns/${campaignId}/${action}`,
      { method: 'PATCH' },
    )

    setNotice(result.message || `Campaign ${action} successful.`)
    await loadDashboard()
  } catch (error) {
    setNotice(getErrorMessage(error))
  }
}


  async function loadDashboard() {

    setLoading(true)

    setError('')



    try {

      const results = await Promise.all([

        request<unknown>('/emails/scheduled'),

        request<unknown>('/emails/sent'),

        request<unknown>('/campaigns'),

      ])



      setScheduled(extractRecords(results[0]))

      setSent(extractRecords(results[1]))





      const campaignData = results[2]





      if (

        campaignData &&

        typeof campaignData === 'object' &&

        'data' in campaignData &&

        Array.isArray((campaignData as { data: unknown }).data)

      ) {

        setCampaigns((campaignData as { data: Campaign[] }).data)



        setTotalCampaigns(

          (campaignData as { pagination?: { total?: number } }).pagination?.total

            ?? (campaignData as { data: Campaign[] }).data.length

        )

      } else if (Array.isArray(campaignData)) {

        setCampaigns(campaignData as Campaign[])

        setTotalCampaigns(campaignData.length)

      } else {

        setCampaigns([])

        setTotalCampaigns(0)

      }



    } catch (err) {

      setError(

        `${getErrorMessage(err)} Check that your backend is running at ${API_BASE}.`,

      )

    } finally {

      setLoading(false)

    }

  }





  useEffect(() => {

    if (user && googleCredential) {

      void loadDashboard();

    }

  }, [user, googleCredential]);





  async function handleFile(file?: File) {

    if (!file) return



    setFileName(file.name)



    try {

      const text = await file.text()

      const parsed = parseRecipients(text)



      if (parsed.length === 0) {

        setNotice('No valid email addresses found in that file.')

        return

      }



      setRecipientText((previous) => {

        const existing = parseRecipients(previous)

        return [...new Set([...existing, ...parsed])].join('\n')

      })



      setNotice(`Imported ${parsed.length} unique email address(es).`)

    } catch {

      setNotice('Could not read this file. Try a CSV or plain-text file.')

    }

  }



  function resetCompose() {

    setSubject('')

    setBody('')

    setRecipientText('')

    setStartAt('')

    setDelaySeconds('60')

    setHourlyLimit('100')

    setFileName('')

    setNotice('')

    if (fileInput.current) fileInput.current.value = ''

  }



  async function submitCampaign() {

    setNotice('')



    if (!subject.trim() || !body.trim()) {

      setNotice('Please enter both a subject and an email message.')

      return

    }



    if (recipients.length === 0) {

      setNotice('Add at least one valid recipient email address.')

      return

    }



    const delay = Number(delaySeconds)

    const limit = Number(hourlyLimit)



    if (!Number.isInteger(delay) || delay < 0) {

      setNotice('Delay must be a whole number of seconds (0 or more).')

      return

    }



    if (!Number.isInteger(limit) || limit < 1) {

      setNotice('Hourly limit must be a whole number greater than zero.')

      return

    }



    const scheduledDate = startAt ? new Date(startAt) : new Date()



    if (Number.isNaN(scheduledDate.getTime())) {

      setNotice('Please select a valid start date and time.')

      return

    }



    setSubmitting(true)



    try {

      await request('/campaigns', {

        method: 'POST',

        headers: {

          'Idempotency-Key': crypto.randomUUID(),

        },

        body: JSON.stringify({

          subject: subject.trim(),

          body: body.trim(),

          recipients,

          startAt: scheduledDate.toISOString(),

          delaySeconds: delay,

          hourlyLimit: limit,

        }),

      })



      setNotice('Campaign created successfully.')

      resetCompose()

      setComposeOpen(false)

      setPage('scheduled')

      await loadDashboard()

    } catch (err) {

      setNotice(getErrorMessage(err))

    } finally {

      setSubmitting(false)

    }

  }



  const rows = (page === 'scheduled' ? scheduled : sent).filter((email) => {
    const query = searchQuery.trim().toLowerCase()
    const matchesQuery = !query || `${email.recipient} ${getEmailSubject(email)}`.toLowerCase().includes(query)
    return matchesQuery && (!failedOnly || email.status.toLowerCase() === 'failed')
  })

  if (!user) {
    return (
      <div className="login-page">
        <section className="login-card">
          <h1>Login</h1>
          <div className="google-login-control">
            <div className="google-login-face" aria-hidden="true">
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.7c3.9-3.6 6-8.8 6-15Z" />
                <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.7-5.1c-1.9 1.3-4.1 2-6.8 2-5.2 0-9.6-3.5-11.2-8.2H5.9v5.2A20 20 0 0 0 24 44Z" />
                <path fill="#FBBC05" d="M12.8 27.8a12 12 0 0 1 0-7.6V15H5.9a20 20 0 0 0 0 17.9l6.9-5.1Z" />
                <path fill="#EA4335" d="M24 12c3 0 5.7 1 7.8 3.1l5.9-5.9C34.1 5.8 29.5 4 24 4A20 20 0 0 0 5.9 15l6.9 5.2C14.4 15.5 18.8 12 24 12Z" />
              </svg>
              <span>Login with Google</span>
            </div>
            <GoogleLogin
              text="signin_with"
              shape="rectangular"
              theme="outline"
              width="238"
              onSuccess={async (credentialResponse) => {
                try {
                  setAuthError('')
                  if (!credentialResponse.credential) {
                    setAuthError('Google did not return a credential.')
                    return
                  }

                  const response = await fetch(`${API_BASE}/auth/google`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ credential: credentialResponse.credential }),
                  })
                  const data = await response.json()

                  if (!response.ok) {
                    throw new Error(data.error || 'Google authentication failed.')
                  }
                  if (!data.user?.id || !data.user?.email) {
                    throw new Error('Invalid user details returned by the server.')
                  }

                  setGoogleCredential(credentialResponse.credential)
                  setUser({
                    sub: data.user.id,
                    email: data.user.email,
                    name: data.user.name,
                    picture: data.user.picture,
                  })
                } catch (authError) {
                  setAuthError(
                    authError instanceof Error
                      ? authError.message
                      : 'Google sign-in failed. Please try again.',
                  )
                }
              }}
              onError={() => setAuthError('Google sign-in failed. Please try again.')}
            />
          </div>
          <div className="login-divider"><span>or sign up through email</span></div>
          <form
            className="email-login-form"
            onSubmit={(event) => {
              event.preventDefault()
              setAuthError('Email and password sign-in is not available. Please use Google.')
            }}
          >
            <input
              aria-label="Email ID"
              type="email"
              autoComplete="email"
              placeholder="Email ID"
              value={loginEmail}
              onChange={(event) => setLoginEmail(event.target.value)}
            />
            <input
              aria-label="Password"
              type="password"
              autoComplete="current-password"
              placeholder="Password"
              value={loginPassword}
              onChange={(event) => setLoginPassword(event.target.value)}
            />
            <button type="submit">Login</button>
          </form>
          {authError && <p className="login-error">{authError}</p>}
        </section>
      </div>
    )
  }

  const changePage = (nextPage: Page) => {
    setPage(nextPage)
    setSelectedEmail(null)
    setFailedOnly(false)
    setMobileMenuOpen(false)
  }

  const formatListDate = (value?: string) => {
    if (!value) return 'No date set'
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return value
    return date.toLocaleString([], {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
    })
  }

  return (
    <div className={`app-shell ${composeOpen ? 'compose-active' : ''}`}>
      {!composeOpen && (
        <aside className={`sidebar ${mobileMenuOpen ? 'sidebar-open' : ''}`}>
          <a className="brand" href="#" aria-label="MailFlow home">
            <span className="brand-wordmark">ONB</span>
          </a>

          <button
            className="account-switcher"
            type="button"
            aria-label={`Signed in as ${user.name}`}
          >
            {user.picture ? (
              <img
                className="avatar profile-picture"
                src={user.picture}
                alt=""
                referrerPolicy="no-referrer"
                onError={(event) => { event.currentTarget.style.display = 'none' }}
              />
            ) : (
              <span className="avatar">{user.name.charAt(0).toUpperCase()}</span>
            )}
            <span className="profile-info">
              <strong>{user.name}</strong>
              <span>{user.email}</span>
            </span>
            <ChevronDown size={14} />
          </button>

          <button
            className="compose-button"
            onClick={() => {
              setNotice('')
              setComposeOpen(true)
              setMobileMenuOpen(false)
            }}
          >
            <Plus size={16} />
            Compose
          </button>

          <p className="nav-label">CORE</p>
          <button
            className={`nav-item ${page === 'scheduled' ? 'active' : ''}`}
            onClick={() => changePage('scheduled')}
          >
            <Clock3 size={16} />
            <span>Scheduled</span>
            <span className="nav-count">{scheduled.length}</span>
          </button>
          <button
            className={`nav-item ${page === 'sent' ? 'active' : ''}`}
            onClick={() => changePage('sent')}
          >
            <Send size={16} />
            <span>Sent</span>
            <span className="nav-count">{sent.length}</span>
          </button>
          <button
            className={`nav-item ${page === 'campaigns' ? 'active' : ''}`}
            onClick={() => changePage('campaigns')}
          >
            <FileText size={16} />
            <span>Campaigns</span>
            <span className="nav-count">{campaigns.length}</span>
          </button>

          <div className="sidebar-bottom">
            <div className="profile">
              <span className="profile-product-icon"><Settings2 size={16} /></span>
              <span className="profile-info">
                <strong>MailFlow</strong>
                <span>Email campaign manager</span>
              </span>
              <button
                type="button"
                className="logout-button"
                title="Sign out"
                aria-label="Sign out"
                onClick={() => {
                  googleLogout()
                  setGoogleCredential(null)
                  setUser(null)
                }}
              >
                <LogOut size={16} />
              </button>
            </div>
          </div>
        </aside>
      )}

      {mobileMenuOpen && !composeOpen && (
        <button
          className="mobile-overlay"
          aria-label="Close navigation"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      <main className="main-content">
        {composeOpen ? (
          <section className="compose-screen">
            <header className="compose-topbar">
              <div className="compose-title">
                <button
                  type="button"
                  className="back-button"
                  aria-label="Close compose"
                  disabled={submitting}
                  onClick={() => setComposeOpen(false)}
                >
                  <ArrowLeft size={19} />
                </button>
                <h1>Compose New Email</h1>
              </div>
              <div className="compose-top-actions">
                <button
                  type="button"
                  className="compose-icon-button"
                  aria-label="Upload recipients list"
                  title="Upload recipients list"
                  onClick={() => fileInput.current?.click()}
                >
                  <Paperclip size={16} />
                </button>
                <button
                  type="button"
                  className="compose-icon-button"
                  aria-label="Schedule email"
                  title="Schedule email"
                  onClick={() => setSchedulePanelOpen((open) => !open)}
                >
                  <Clock3 size={16} />
                </button>
                <button
                  type="button"
                  className="outline-green-button"
                  onClick={() => setSchedulePanelOpen((open) => !open)}
                >
                  Send Later
                </button>
                <button
                  type="button"
                  className="send-button"
                  disabled={submitting}
                  onClick={() => void submitCampaign()}
                >
                  {submitting ? 'Sending...' : 'Send'}
                </button>
              </div>
              {schedulePanelOpen && (
                <div className="schedule-popover">
                  <strong>Send Later</strong>
                  <label htmlFor="start-at">Pick date &amp; time</label>
                  <input
                    id="start-at"
                    type="datetime-local"
                    value={startAt}
                    onChange={(event) => setStartAt(event.target.value)}
                  />
                  <div className="schedule-suggestions">
                    {[10, 11, 15].map((hour) => {
                      const tomorrow = new Date()
                      tomorrow.setDate(tomorrow.getDate() + 1)
                      tomorrow.setHours(hour, 0, 0, 0)
                      return (
                        <button
                          type="button"
                          key={hour}
                          onClick={() => {
                            const localDate = new Date(tomorrow.getTime() - tomorrow.getTimezoneOffset() * 60000)
                            setStartAt(localDate.toISOString().slice(0, 16))
                          }}
                        >
                          Tomorrow, {hour > 12 ? `${hour - 12}:00 PM` : `${hour}:00 AM`}
                        </button>
                      )
                    })}
                  </div>
                  <div className="schedule-actions">
                    <button type="button" onClick={() => setSchedulePanelOpen(false)}>Cancel</button>
                    <button
                      type="button"
                      className="outline-green-button"
                      onClick={() => setSchedulePanelOpen(false)}
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </header>

            <div className="compose-content">
              <div className="compose-row">
                <span className="compose-label">From</span>
                <button type="button" className="from-account">
                  {user.email}<ChevronDown size={13} />
                </button>
              </div>
              <div className="compose-row recipient-row">
                <label className="compose-label" htmlFor="recipients">To</label>
                <div className="recipient-input-wrap">
                  <textarea
                    id="recipients"
                    rows={1}
                    placeholder="recipient@example.com"
                    value={recipientText}
                    onChange={(event) => setRecipientText(event.target.value)}
                  />
                  <button
                    type="button"
                    className="upload-list-button"
                    onClick={() => fileInput.current?.click()}
                  >
                    <Upload size={14} /> Upload List
                  </button>
                </div>
              </div>
              <div className="recipient-meta">
                {recipients.length > 0 && (
                  <div className="recipient-chips">
                    {recipients.slice(0, 3).map((recipient) => (
                      <span className="recipient-chip" key={recipient}>{recipient}</span>
                    ))}
                    {recipients.length > 3 && (
                      <span className="recipient-chip recipient-overflow">+{recipients.length - 3}</span>
                    )}
                  </div>
                )}
                <span>{recipients.length} valid recipients</span>
                {fileName && <span className="file-name">{fileName}</span>}
              </div>
              <input
                ref={fileInput}
                type="file"
                accept=".csv,.txt,text/plain,text/csv"
                hidden
                onChange={(event) => void handleFile(event.target.files?.[0])}
              />
              <div className="compose-row">
                <label className="compose-label" htmlFor="subject">Subject</label>
                <input
                  id="subject"
                  className="compose-line-input"
                  type="text"
                  placeholder="Subject"
                  value={subject}
                  onChange={(event) => setSubject(event.target.value)}
                />
              </div>
              <div className="delivery-options">
                <label htmlFor="delay">Delay between 2 emails</label>
                <input
                  id="delay"
                  type="number"
                  min="0"
                  step="1"
                  value={delaySeconds}
                  onChange={(event) => setDelaySeconds(event.target.value)}
                />
                <label htmlFor="hourly-limit">Hourly Limit</label>
                <input
                  id="hourly-limit"
                  type="number"
                  min="1"
                  step="1"
                  value={hourlyLimit}
                  onChange={(event) => setHourlyLimit(event.target.value)}
                />
              </div>

              <div className="email-editor">
                <textarea
                  id="body"
                  className="message-textarea"
                  placeholder="Type Your Reply..."
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                />
                <div className="editor-toolbar" aria-hidden="true">
                  <span className="editor-tool">↶</span>
                  <span className="editor-tool">↷</span>
                  <span className="toolbar-divider" />
                  <span className="editor-tool"><AlignLeft size={15} /></span>
                  <span className="toolbar-divider" />
                  <span className="editor-tool"><Bold size={15} /></span>
                  <span className="editor-tool"><Italic size={15} /></span>
                  <span className="editor-tool"><Underline size={15} /></span>
                  <span className="toolbar-divider" />
                  <span className="editor-tool"><List size={16} /></span>
                  <span className="editor-tool"><ListOrdered size={16} /></span>
                  <span className="editor-tool">❝</span>
                  <span className="editor-tool"><Strikethrough size={15} /></span>
                </div>
              </div>

              {notice && (
                <div className={`form-notice ${notice.includes('successfully') || notice.includes('Imported') ? 'success' : 'warning'}`}>
                  {notice}
                </div>
              )}
              {error && <div className="error-banner"><AlertCircle size={16} /><span>{error}</span></div>}
            </div>
          </section>
        ) : (
          <>
            <div className="app-titlebar">MailFlow</div>
            <header className="mail-toolbar">
              <button
                className="mobile-menu-button"
                aria-label="Open navigation"
                onClick={() => setMobileMenuOpen(true)}
              >
                <Menu size={18} />
              </button>
              {selectedEmail ? (
                <div className="detail-toolbar">
                  <button
                    type="button"
                    className="mail-icon-button"
                    aria-label="Back to emails"
                    onClick={() => setSelectedEmail(null)}
                  >
                    <ArrowLeft size={18} />
                  </button>
                  <h1>{getEmailSubject(selectedEmail)}</h1>
                  <div className="detail-actions" aria-hidden="true">
                    <span className="mail-icon-button"><Star size={16} /></span>
                    <span className="mail-icon-button"><Archive size={16} /></span>
                    <span className="mail-icon-button"><Trash2 size={16} /></span>
                  </div>
                </div>
              ) : (
                <>
                  <label className="search-box">
                    <Search size={15} />
                    <input
                      type="search"
                      placeholder="Search"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                    />
                  </label>
                  <div className="toolbar-actions">
                    {page !== 'campaigns' && (
                      <button
                        className={`mail-icon-button ${failedOnly ? 'active-filter' : ''}`}
                        type="button"
                        title={failedOnly ? 'Show all emails' : 'Show failed emails'}
                        aria-label={failedOnly ? 'Show all emails' : 'Show failed emails'}
                        aria-pressed={failedOnly}
                        onClick={() => setFailedOnly((value) => !value)}
                      >
                        <Filter size={15} />
                      </button>
                    )}
                    <button
                      className="mail-icon-button"
                      type="button"
                      title="Refresh emails"
                      aria-label="Refresh emails"
                      onClick={() => void loadDashboard()}
                    >
                      <RefreshCw size={15} />
                    </button>
                  </div>
                </>
              )}
            </header>

            <section className="mail-content">
              {error && (
                <div className="error-banner">
                  <AlertCircle size={17} />
                  <span>{error}</span>
                  <button onClick={() => void loadDashboard()}>Retry</button>
                </div>
              )}

              {selectedEmail ? (
                <article className="email-detail">
                  <div className="message-meta">
                    <span className="sender-avatar">{(selectedEmail.recipient || '?').charAt(0).toUpperCase()}</span>
                    <div>
                      <strong>{selectedEmail.recipient || 'Unknown recipient'}</strong>
                      <span>to me</span>
                    </div>
                    <time>{formatDate(page === 'scheduled' ? selectedEmail.scheduledAt : selectedEmail.sentAt)}</time>
                  </div>
                  <div className="message-body">
                    {selectedEmail.body || selectedEmail.campaign?.body || 'No message content is available for this email.'}
                  </div>
                </article>
              ) : page === 'campaigns' ? (
                <section className="campaign-list">
                  <div className="list-heading">
                    <div><strong>Campaigns</strong><span>{totalCampaigns} campaigns</span></div>
                    <button className="outline-green-button" onClick={() => setComposeOpen(true)}>
                      <Plus size={15} /> Compose
                    </button>
                  </div>
                  {notice && (
                    <div className={`form-notice ${notice.toLowerCase().includes('success') ? 'success' : 'warning'}`}>
                      {notice}
                    </div>
                  )}
                  {loading ? (
                    <div className="state-message"><div className="spinner" /><strong>Loading campaigns...</strong></div>
                  ) : campaigns.length === 0 ? (
                    <div className="state-message">
                      <div className="empty-icon"><Inbox size={23} /></div>
                      <strong>No campaigns yet</strong>
                      <span>Create your first email campaign to get started.</span>
                      <button className="secondary-button" onClick={() => setComposeOpen(true)}>
                        <Plus size={15} /> Compose an email
                      </button>
                    </div>
                  ) : campaigns.map((campaign) => (
                    <article className="campaign-row" key={campaign.id}>
                      <div className="campaign-copy">
                        <strong>{campaign.subject || '(no subject)'}</strong>
                        <span>{formatDate(campaign.createdAt)}</span>
                      </div>
                      <span className={`status-pill ${campaign.status.toLowerCase()}`}>
                        <span className="status-dot" />{campaign.status}
                      </span>
                      <div className="campaign-actions">
                        {campaign.status.toLowerCase() === 'paused' ? (
                          <button onClick={() => void updateCampaignStatus(campaign.id, 'resume')}>Resume</button>
                        ) : campaign.status.toLowerCase() === 'active' ? (
                          <button onClick={() => void updateCampaignStatus(campaign.id, 'pause')}>Pause</button>
                        ) : null}
                        {!['cancelled', 'completed'].includes(campaign.status.toLowerCase()) && (
                          <button onClick={() => void updateCampaignStatus(campaign.id, 'cancel')}>Cancel</button>
                        )}
                      </div>
                    </article>
                  ))}
                </section>
              ) : (
                <section className="mail-list" aria-label={page === 'scheduled' ? 'Scheduled emails' : 'Sent emails'}>
                  {loading ? (
                    <div className="state-message"><div className="spinner" /><strong>Loading emails...</strong></div>
                  ) : rows.length === 0 ? (
                    <div className="state-message">
                      <div className="empty-icon"><Inbox size={23} /></div>
                      <strong>{searchQuery ? 'No matching emails' : page === 'scheduled' ? 'No scheduled emails yet' : 'No sent emails yet'}</strong>
                      <span>
                        {searchQuery
                          ? 'Try a different search.'
                          : page === 'scheduled'
                            ? 'Compose your first email and it will appear here.'
                            : 'Your sent emails will appear here once they are processed.'}
                      </span>
                      {!searchQuery && (
                        <button className="secondary-button" onClick={() => setComposeOpen(true)}>
                          <Plus size={15} /> Compose an email
                        </button>
                      )}
                    </div>
                  ) : rows.map((email) => (
                    <button
                      type="button"
                      className="mail-row"
                      key={email.id}
                      onClick={() => setSelectedEmail(email)}
                    >
                      <span className="mail-recipient">To: {email.recipient || 'Unknown recipient'}</span>
                      {page === 'scheduled' ? (
                        <span className="mail-time"><Clock3 size={12} /> {formatListDate(email.scheduledAt)}</span>
                      ) : (
                        <span className={`mail-status ${email.status.toLowerCase()}`}>
                          {email.status.charAt(0).toUpperCase() + email.status.slice(1).toLowerCase()}
                        </span>
                      )}
                        <span className="mail-subject">{getEmailSubject(email)}</span>
                      <span className="mail-snippet">
                        {email.errorMessage || (email.status ? `· ${email.status}` : '')}
                      </span>
                      <Star className="row-star" size={15} />
                    </button>
                  ))}
                </section>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  )
}

export default App
