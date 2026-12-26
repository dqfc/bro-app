/** The same mark as public/icon.svg. */
export const Logo = ({ size = 40 }: { size?: number }) => (
  <img className="logo" src="/icon.svg" width={size} height={size} alt="" draggable={false} />
);
