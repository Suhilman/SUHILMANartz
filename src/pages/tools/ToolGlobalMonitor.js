import React from 'react';
import { FaGlobeAsia } from 'react-icons/fa';
import ToolShell from '../../components/tools/ToolShell';
import GlobalMonitor from './monitor/GlobalMonitor';

const ToolGlobalMonitor = () => (
  <ToolShell
    title="Global Monitor"
    icon={<FaGlobeAsia />}
    subtitle="Live globe: earthquakes, storms, rain radar, wind, satellites, undersea cables"
    badge="Live data"
    bleed
  >
    <GlobalMonitor />
  </ToolShell>
);

export default ToolGlobalMonitor;
