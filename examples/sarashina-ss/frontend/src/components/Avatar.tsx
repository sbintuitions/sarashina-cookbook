import { spriteUrl } from "../render/sprites";
import { useStore } from "../store";

/** Front-facing standing frame of the persona's character sheet. ``sprite``
 * defaults to the current run's persona's. */
export function Avatar({ name, size = 32, sprite }: { name: string; size?: number; sprite?: string | null }) {
  const own = useStore((s) => s.personas[name]?.sprite);
  return (
    <span
      className="avatar"
      title={name}
      style={{
        width: size,
        height: size,
        backgroundImage: `url(${spriteUrl(name, sprite === undefined ? own : sprite)})`,
        backgroundSize: `${size * 3}px ${size * 4}px`,
        backgroundPosition: `-${size}px 0`,
      }}
    />
  );
}
