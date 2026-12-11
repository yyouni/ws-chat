import { useEffect, useLayoutEffect, useRef, useState } from 'react'

const timeFormat = new Intl.DateTimeFormat('ru', {
  dateStyle: 'short',
  timeStyle: 'short',
})

export default function App() {
  const [status, setStatus] = useState('connecting')
  const [messages, setMessages] = useState([])
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const socketRef = useRef(null)
  const logRef = useRef(null)
  const messageRef = useRef(null)
  const followLatest = useRef(true)

  useEffect(() => {
    let disposed = false
    let retryTimer

    const url = new URL('/ws', window.location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'

    function connect() {
      const socket = new WebSocket(url)
      socketRef.current = socket

      socket.onmessage = ({ data }) => {
        if (disposed) return

        const event = JSON.parse(data)
        switch (event.type) {
          case 'history':
            followLatest.current = true
            setMessages(event.messages)
            setStatus('online')
            break
          case 'sent':
            followLatest.current = true
            setMessages((current) => [...current, event.message])
            setText('')
            setSending(false)
            break
          case 'message':
            setMessages((current) => [...current, event.message])
            break
          case 'error':
            setSending(false)
            setError(event.error)
            break
        }
      }

      socket.onclose = () => {
        if (disposed) return

        setStatus('reconnecting')
        setSending(false)
        retryTimer = window.setTimeout(connect, 1500)
      }
    }

    connect()
    return () => {
      disposed = true
      window.clearTimeout(retryTimer)
      socketRef.current?.close()
    }
  }, [])

  useLayoutEffect(() => {
    const log = logRef.current
    if (followLatest.current) log.scrollTop = log.scrollHeight
  }, [messages])

  function handleScroll(event) {
    const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
    followLatest.current = scrollHeight - scrollTop - clientHeight < 48
  }

  function handleSubmit(event) {
    event.preventDefault()

    const socket = socketRef.current
    if (status !== 'online' || socket?.readyState !== WebSocket.OPEN || sending) return

    setError('')
    socket.send(JSON.stringify({ name: name.trim(), text: text.trim() }))
    setSending(true)
    messageRef.current.focus()
  }

  const statusText = {
    connecting: 'Подключение…',
    online: 'В сети',
    reconnecting: 'Переподключение…',
  }[status]

  return (
    <main className="chat">
      <header className="chat-header">
        <h1>Общий чат</h1>
        <p className="connection" data-status={status} role="status">{statusText}</p>
      </header>

      <div
        className="chat-log"
        role="log"
        aria-label="История сообщений"
        tabIndex={0}
        ref={logRef}
        onScroll={handleScroll}
      >
        {messages.length > 0 ? (
          <ol className="message-list" role="list">
            {messages.map((message) => (
              <li className="message" key={message.id}>
                <div className="message-meta">
                  <strong>{message.name}</strong>
                  <time dateTime={message.created_at}>
                    {timeFormat.format(new Date(message.created_at))}
                  </time>
                </div>
                <p>{message.text}</p>
              </li>
            ))}
          </ol>
        ) : status === 'online' ? (
          <p className="empty-log">Сообщений пока нет</p>
        ) : null}
      </div>

      <form className="composer" onSubmit={handleSubmit}>
        <div className="field name-field">
          <label htmlFor="chat-name">Имя</label>
          <input
            id="chat-name"
            autoComplete="nickname"
            maxLength={40}
            placeholder="Гость"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>

        <div className="field message-field">
          <label htmlFor="chat-message">Сообщение</label>
          <input
            id="chat-message"
            ref={messageRef}
            autoComplete="off"
            enterKeyHint="send"
            maxLength={1000}
            pattern={String.raw`.*\S.*`}
            required
            readOnly={sending}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>

        <button type="submit" disabled={status !== 'online' || sending}>Отправить</button>
        <p className="send-error" role="alert">{error}</p>
      </form>
    </main>
  )
}
