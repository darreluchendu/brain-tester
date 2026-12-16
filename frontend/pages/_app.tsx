import type { AppProps } from 'next/app';
import Head from 'next/head';
import '@radix-ui/themes/styles.css';
import '../styles/globals.css';
import { Theme } from '@radix-ui/themes';

// Global chrome for every page: Radix Themes (light, indigo accent) plus our
// small globals.css for the bits Themes doesn't cover (page gradient, A–Z
// strip tiles, sticky top bar, ledger live tint, winner banner).
export default function App({ Component, pageProps }: AppProps) {
  return (
    <Theme appearance="light" accentColor="indigo" grayColor="slate" radius="medium" hasBackground={false}>
      <Head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Letter Word Game</title>
      </Head>
      <Component {...pageProps} />
    </Theme>
  );
}