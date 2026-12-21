import { Video } from "swift-rust/video";

export default function Page() {
  return (
    <main>
      <h1>Video</h1>
      <p>
        <code>{"<Video>"}</code> plays your own files, or YouTube and Vimeo links, with the same
        props.
      </p>
      <Video
        src="https://www.youtube.com/watch?v=aqz-KE-bpKQ"
        title="Big Buck Bunny"
        aspectRatio="16 / 9"
        width="100%"
      />
    </main>
  );
}
