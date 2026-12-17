import React from 'react';
import { FaBroadcastTower } from 'react-icons/fa';
import ToolShell from '../../components/tools/ToolShell';
import { LiveRadio } from './media/LiveMedia';
import { RADIO_STATIONS } from './media/channels';

const ToolLiveRadio = () => (
  <ToolShell
    title="Radio Indonesia"
    icon={<FaBroadcastTower />}
    subtitle={`${RADIO_STATIONS.length} live stations: RRI, local FM and net radio`}
    badge="Live stream"
  >
    <LiveRadio stations={RADIO_STATIONS} />
  </ToolShell>
);

export default ToolLiveRadio;
