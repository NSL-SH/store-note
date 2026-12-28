import { Navigate, Route, Routes } from 'react-router-dom'
import Layout from './components/Layout'
import Releases from './pages/Releases'
import Release from './pages/Release'
import Commits from './pages/Commits'
import Apps from './pages/Apps'
import Protocol from './pages/Protocol'
import Chat from './pages/Chat'
import Status from './pages/Status'
import Usage from './pages/Usage'
import Weekly from './pages/Weekly'
import Settings from './pages/Settings'

export default function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Releases />} />
        <Route path="/releases/:id" element={<Release />} />
        <Route path="/commits" element={<Commits />} />
        <Route path="/apps" element={<Apps />} />
        <Route path="/apps/:key" element={<Apps />} />
        <Route path="/protocol" element={<Protocol />} />
        <Route path="/chat" element={<Chat />} />
        <Route path="/status" element={<Status />} />
        <Route path="/usage" element={<Usage />} />
        <Route path="/weekly" element={<Weekly />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  )
}
