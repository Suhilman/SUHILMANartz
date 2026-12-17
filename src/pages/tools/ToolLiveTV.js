import React from 'react';
import { FaTv } from 'react-icons/fa';
import ToolShell from '../../components/tools/ToolShell';
import { LiveTV } from './media/LiveMedia';
import { TV_CHANNELS } from './media/channels';

const ToolLiveTV = () => (
  <ToolShell
    title="TV Indonesia"
    icon={<FaTv />}
    subtitle={`${TV_CHANNELS.length} live channels: TVRI, regional and YouTube broadcasts`}
    badge="Live stream"
  >
    <LiveTV channels={TV_CHANNELS} />
  </ToolShell>
);

export default ToolLiveTV;
