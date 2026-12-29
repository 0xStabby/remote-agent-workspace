import type { Meta, StoryObj } from '@storybook/react-webpack5';
import { Login } from './Login';
import '../styles.css';
const meta = { component: Login, args: { setup: false, onLogin: () => {} } } satisfies Meta<
  typeof Login
>;
export default meta;
export const SignIn: StoryObj<typeof meta> = {};
export const Setup: StoryObj<typeof meta> = { args: { setup: true } };
