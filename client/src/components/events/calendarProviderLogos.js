import { defineComponent, h } from 'vue';

/** Official multicolor Google "G" mark */
const GoogleLogo = defineComponent({
  name: 'GoogleLogo',
  setup() {
    return () =>
      h(
        'svg',
        { viewBox: '0 0 24 24', fill: 'none', xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true' },
        [
          h('path', {
            d: 'M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z',
            fill: '#4285F4'
          }),
          h('path', {
            d: 'M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z',
            fill: '#34A853'
          }),
          h('path', {
            d: 'M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z',
            fill: '#FBBC05'
          }),
          h('path', {
            d: 'M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z',
            fill: '#EA4335'
          })
        ]
      );
  }
});

/** Microsoft four-square mark */
const MicrosoftLogo = defineComponent({
  name: 'MicrosoftLogo',
  setup() {
    return () =>
      h(
        'svg',
        { viewBox: '0 0 24 24', fill: 'none', xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true' },
        [
          h('rect', { x: '1', y: '1', width: '10', height: '10', fill: '#F25022' }),
          h('rect', { x: '13', y: '1', width: '10', height: '10', fill: '#7FBA00' }),
          h('rect', { x: '1', y: '13', width: '10', height: '10', fill: '#00A4EF' }),
          h('rect', { x: '13', y: '13', width: '10', height: '10', fill: '#FFB900' })
        ]
      );
  }
});

/** Zoom mark */
const ZoomLogo = defineComponent({
  name: 'ZoomLogo',
  setup() {
    return () =>
      h(
        'svg',
        { viewBox: '0 0 24 24', fill: 'none', xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true' },
        [
          h('rect', { x: '1', y: '5', width: '14', height: '11', rx: '2.5', fill: '#2D8CFF' }),
          h('path', {
            d: 'M16.5 9.2l5.2-2.6c.6-.3 1.3.1 1.3.8v9.2c0 .7-.7 1.1-1.3.8l-5.2-2.6V9.2z',
            fill: '#2D8CFF'
          })
        ]
      );
  }
});

/** Jio Meet–style mark (green video badge) */
const JioMeetLogo = defineComponent({
  name: 'JioMeetLogo',
  setup() {
    return () =>
      h(
        'svg',
        { viewBox: '0 0 24 24', fill: 'none', xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true' },
        [
          h('rect', { x: '1', y: '1', width: '22', height: '22', rx: '6', fill: '#0A5C2E' }),
          h('path', {
            d: 'M7 9.2c0-.66.54-1.2 1.2-1.2h4.6c.66 0 1.2.54 1.2 1.2v5.6c0 .66-.54 1.2-1.2 1.2H8.2c-.66 0-1.2-.54-1.2-1.2V9.2z',
            fill: '#fff'
          }),
          h('path', {
            d: 'M15.2 10.3l3.1-1.55c.45-.22.95.11.95.62v5.26c0 .51-.5.84-.95.62l-3.1-1.55v-3.4z',
            fill: '#fff'
          })
        ]
      );
  }
});

export const CALENDAR_PROVIDER_LOGOS = {
  google: GoogleLogo,
  microsoft: MicrosoftLogo,
  zoom: ZoomLogo,
  jio_meet: JioMeetLogo
};
