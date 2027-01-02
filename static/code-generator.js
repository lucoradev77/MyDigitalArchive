(() => {
  const $ = id => document.getElementById(id);
  const dialog = $("codeGeneratorDialog");
  let imageBlob = null, imageUrl = "", revision = 0;
  function invalidate() {
    revision++;
    imageBlob = null;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = "";
    $("codePreview").removeAttribute("src");
    $("codePreview").hidden = true;
    $("copyCodeImage").disabled = true;
    $("codeStatus").textContent = "";
  }
  $("openCodeGenerator").onclick = () => dialog.showModal();
  $("closeCodeGenerator").onclick = () => dialog.close();
  $("codeKind").onchange = invalidate;
  $("codeValue").oninput = invalidate;
  $("codeGeneratorForm").onsubmit = async event => {
    event.preventDefault();
    invalidate();
    const requestRevision = revision;
    $("codeStatus").textContent = "Generazione in corso…";
    try {
      const response = await fetch("/api/code-generator", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({type: $("codeKind").value, value: $("codeValue").value})
      });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || "Generazione non riuscita.");
      }
      const blob = await response.blob();
      if (requestRevision !== revision) return;
      imageBlob = blob;
      imageUrl = URL.createObjectURL(blob);
      $("codePreview").src = imageUrl;
      $("codePreview").hidden = false;
      $("copyCodeImage").disabled = false;
      $("codeStatus").textContent = "Immagine pronta.";
    } catch (error) {
      if (requestRevision === revision) $("codeStatus").textContent = error.message;
    }
  };
  $("copyCodeImage").onclick = async () => {
    if (!imageBlob) return;
    try {
      if (!navigator.clipboard?.write || !window.ClipboardItem) throw new Error();
      await navigator.clipboard.write([new ClipboardItem({"image/png": imageBlob})]);
    } catch {
      try {
        if (!window.pywebview?.api?.copy_code_image) throw new Error();
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(",")[1]);
          reader.onerror = reject;
          reader.readAsDataURL(imageBlob);
        });
        await window.pywebview.api.copy_code_image(data);
      } catch {
        $("codeStatus").textContent = "Impossibile copiare l’immagine negli appunti.";
        return;
      }
    }
    $("codeStatus").textContent = "Immagine copiata negli appunti.";
  };
})();
