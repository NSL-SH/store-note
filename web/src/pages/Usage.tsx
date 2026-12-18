import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../api'
import UsageChart from '../components/UsageChart'
import { Button, Card, Empty, ErrorNote, PageTitle } from '../components/ui'

export default function Usage() {
  const [days, setDays] = useState(30)
  const u = useQuery({ queryKey: ['usage', days], queryFn: () => api.usage(days) })
  return (
    <>
      <PageTitle sub="What the writer and the chat spent, as the agent reported it.">Usage</PageTitle>
      <div className="mb-3 flex gap-2">
        {[7, 30, 90].map((d) => (
          <Button key={d} variant={days === d ? 'primary' : 'ghost'} onClick={() => setDays(d)}>
            {d} days
          </Button>
        ))}
      </div>
      {u.error && <ErrorNote error={u.error} />}
      <Card title="Token usage">{u.data ? <UsageChart data={u.data} /> : <Empty>Loading…</Empty>}</Card>
    </>
  )
}
