import type { SVGProps } from 'react';

/**
 * Lucide-style `folder-plus-corner` icon matching exact 24x24 stroke geometry
 * (folder silhouette with a plus tucked in the bottom-right corner).
 */
export function FolderPlusCornerIcon({
  size = 18,
  strokeWidth = 2,
  ...props
}: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M12 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v4" />
      <path d="M18 14v8" />
      <path d="M14 18h8" />
    </svg>
  );
}
