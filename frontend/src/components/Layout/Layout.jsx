import { Outlet } from 'react-router-dom';
import Sidebar from './Sidebar';
import RightPanel from './RightPanel';
import GuestBanner from './GuestBanner';
import './Layout.css';

export default function Layout() {
  return (
    <div className="app-layout" id="app-layout">
      <Sidebar />
      <main className="main-content">
        <GuestBanner />
        <Outlet />
      </main>
      <RightPanel />
    </div>
  );
}
