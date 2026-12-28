// Runs in the page's own context so it can reach Roblox's game launcher.
document.addEventListener("psl-join", (e) => {
  const { placeId, accessCode, linkCode } = JSON.parse(e.detail);
  window.Roblox?.GameLauncher?.joinPrivateGame(placeId, accessCode, linkCode);
});
