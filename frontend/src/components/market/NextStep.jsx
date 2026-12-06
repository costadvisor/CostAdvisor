import UiNextStep from '../ui/NextStep';

/* The bar at the foot of each J3 screen: where you are in the journey and the
 * one button that leads on. `children` are the buttons/links. A thin wrapper
 * over the shared NextStep (components/ui), keeping the jm-next class names. */
const SLOTS = {
  root: 'jm-next', text: 'jm-next-text', step: 'jm-next-step', title: 'jm-next-title',
  sub: 'jm-next-sub', acts: 'jm-next-acts',
};

export default function NextStep({ step, title, sub, children }) {
  return <UiNextStep step={step} title={title} sub={sub} slots={SLOTS}>{children}</UiNextStep>;
}
