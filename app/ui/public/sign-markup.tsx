export function SignMarkup() {
  return () => (
    <div class="sign-rig">
      {"\n      "}
      <svg class="sign-ropes" aria-hidden="true"></svg>
      {"\n      "}
      <p class="sign">
        <span class="sign-face" aria-hidden="true"></span>
        <b>{"OPEN"}</b> <small>{"to full-stack roles"}</small>
      </p>
      {"\n    "}
    </div>
  );
}
