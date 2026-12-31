import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { CockpitPage } from './pages/CockpitPage';
import { IncidentHome, IncidentRoom } from './incidents/IncidentPage';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<CockpitPage />} />
        <Route path="/incidents" element={<IncidentHome />} />
        <Route path="/incidents/:id" element={<IncidentRoom />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
