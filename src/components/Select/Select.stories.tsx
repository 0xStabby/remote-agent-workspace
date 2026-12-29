import React, { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-webpack5';
import { Select } from './index';
import '../../styles.css';
function Example() {
  const [value, setValue] = useState('workspace');
  return (
    <div style={{ padding: 32, maxWidth: 360 }}>
      <label>
        Conversation permissions
        <Select value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="full">Full permissions</option>
          <option value="workspace">Workspace access</option>
          <option value="read-only">Read only</option>
        </Select>
      </label>
      <label>
        Grouped options
        <Select defaultValue="local">
          <optgroup label="Available">
            <option value="local">Local workspace</option>
            <option value="remote">Remote development workspace with a longer description</option>
          </optgroup>
          <optgroup label="Unavailable">
            <option disabled value="offline">
              Offline host
            </option>
          </optgroup>
        </Select>
      </label>
      <label>
        Disabled
        <Select disabled defaultValue="loading">
          <option value="loading">Connecting…</option>
        </Select>
      </label>
    </div>
  );
}
const meta = { component: Select, render: () => <Example /> } satisfies Meta<typeof Select>;
export default meta;
export const Workspace: StoryObj<typeof meta> = {};
