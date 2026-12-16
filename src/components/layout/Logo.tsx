/**
 * The application mark: an aperture with its top blade removed.
 *
 * On a disc of radius R, seams are R/10 wide and centred on lines tangent to a
 * circle of R/3; the channel is |x| < 23R/60. Coordinates are for R = 20 about
 * (24, 24). Keep in sync with scripts/generate_icon.py, extension/make-icons.mjs,
 * extension/welcome.html and, on Android, ic_launcher_monochrome.xml.
 */
const LOGO_COLOR = '#ff4000';

export function Logo({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill={LOGO_COLOR}
      className={className}
      aria-hidden="true"
    >
      <path d="M16.333 26.117V5.528A20 20 0 0 0 4.556 19.317Z" />
      <path d="M31.667 19.574 43.831 26.597A20 20 0 0 0 31.667 5.528Z" />
      <path d="M31.667 21.883V42.472A20 20 0 0 0 43.444 28.683Z" />
      <path d="M29.667 29.581 11.836 39.876A20 20 0 0 0 29.667 43.18Z" />
      <path d="M22 31.698 4.169 21.403A20 20 0 0 0 10.223 38.498Z" />
    </svg>
  );
}
