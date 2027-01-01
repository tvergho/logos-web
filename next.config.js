/** @type {import('next').NextConfig} */

module.exports = {
  // The API must also advertise a ready LD snapshot before it can be selected.
  env: {
    NEXT_PUBLIC_ISOLATED_LD: process.env.NEXT_PUBLIC_ISOLATED_LD ?? 'false',
  },
  reactStrictMode: true,
};
