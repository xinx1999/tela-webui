// English workflow guide content (UI help prose only — never sent to the model).
export const WORKFLOW_GUIDES_EN = {
  "text": {
    "summary": "Generate video and synchronized sound from text alone. Start with a 3–5s test shot, then build multi-segment long takes.",
    "steps": [
      {
        "title": "Define the shot goal first",
        "detail": "Decide whether it is an establishing shot, character action, product close-up, or dialogue. Keep one main action per shot instead of squeezing a whole story into 5 seconds."
      },
      {
        "title": "Pick a matching speed preset",
        "detail": "Use the INT4 4/6/8-step presets in Step 2 to get started. Test motion at lower resolution first, then switch to INT8 or higher pixel counts."
      },
      {
        "title": "Write prompts with shot structure",
        "detail": "On the prompt step, choose single-shot narrative, dialogue, product ad, or long-video templates. Write subject, initial motion, camera move, lighting, and sound in order."
      },
      {
        "title": "Control duration before rendering",
        "detail": "Keep a single pass under ~209 frames. For longer sequences use || segments or storyboard shots; budget dialogue at 2–3 words per second."
      }
    ],
    "materials": [
      {
        "name": "No assets required",
        "hint": "Start directly from text",
        "optional": false
      },
      {
        "name": "Optional voice reference",
        "hint": "A voice reference makes spoken dialogue more stable",
        "optional": true
      }
    ],
    "tips": [
      "Replace vague words like 'cinematic' with concrete details: shot size, camera position, movement, light direction, and color temperature.",
      "When someone speaks, use (S1) and <d>[language] exact line</d>. Do not add <d> tags when reusing reference audio."
    ]
  },
  "frames": {
    "summary": "Control the start and end of a shot with first and last frames. Ideal for one continuous motion of the same character or scene.",
    "steps": [
      {
        "title": "Prepare keyframe images",
        "detail": "First and last frames should share the same person, outfit, framing, and lighting. Larger aspect or composition gaps cause jumps in between."
      },
      {
        "title": "Decide first, last, or both",
        "detail": "Pass only a first frame to anchor the start, or a last frame to target an end. Passing both locks start and end. Using the same image for both creates a loop."
      },
      {
        "title": "Upload keyframes on the prompt step",
        "detail": "First/last frames are unnumbered keyframes — do not write <Picture 1> in the prompt. Describe intermediate motion, camera path, physics, and ambience."
      },
      {
        "title": "Give the motion enough time",
        "detail": "5 seconds is about 124 frames. For walking, turning, or big camera moves, extend to 141–209 frames so motion is not cut off."
      }
    ],
    "materials": [
      {
        "name": "First frame image",
        "hint": "Shot start; optional",
        "optional": true
      },
      {
        "name": "Last frame image",
        "hint": "Shot end; optional",
        "optional": true
      },
      {
        "name": "Two images of the same ratio",
        "hint": "Recommended: 9:16 portrait pair or 16:9 landscape pair",
        "optional": true
      }
    ],
    "tips": [
      "First/last frames bridge motion, not identity swaps. Use Video Swap or Image Creation to change a face or outfit.",
      "Composition is already set by the frames — avoid repeating static descriptions in the prompt; describe 'how A moves to B'."
    ]
  },
  "character": {
    "summary": "Swap a reference person into a performance video while preserving motion, camera, pacing, and optional original audio.",
    "steps": [
      {
        "title": "Choose an H3 Ref2VA swap checkpoint",
        "detail": "Use Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors with the Pika Ref2VA 6-step LoRA. This is plain Ref2VA swapping and needs no extra preset."
      },
      {
        "title": "Prepare person and performance footage",
        "detail": "Use a clear front-facing, evenly lit, unoccluded person image (or bake a character RefMod first) plus a 3–9s performance clip. For full body/outfit replacement prefer full-body or at-least-knee-length references; head-only crops make the model keep the source body shape. Portrait sources stay portrait, first test at ~0.57 MP."
      },
      {
        "title": "Provide a character identity source",
        "detail": "Provide at least one of a person image or RefMod. Reusing a RefMod alone needs no repeated image upload; combining both stabilizes identity. Full swap usually uses hero:1:1, with 0.85 being softer."
      },
      {
        "title": "Upload in order",
        "detail": "A person image becomes <Picture 1> and the reference video becomes <Video 1>. A RefMod alone does not take <Picture 1>; the prompt automatically references the selected RefMod."
      },
      {
        "title": "Choose audio mode in parameters",
        "detail": "Video Swap has one template; audio is selected in parameters (keep reference, mute, or generate). The template rewrites its audio section to match. To generate new lines, use the swap-with-dialogue template."
      },
      {
        "title": "Let image / RefMod drive identity and outfit",
        "detail": "After uploading a person image or choosing a RefMod, apply the Video Swap template below: face, hair, body shape, full outfit, shoes, and accessories all follow the reference, with no separate appearance text needed."
      }
    ],
    "materials": [
      {
        "name": "Full-body or half-body person photo",
        "hint": "Source of identity, body shape, and outfit; use alone or with RefMod",
        "optional": true
      },
      {
        "name": "Performance reference video",
        "hint": "Source of motion, camera, and original audio",
        "optional": false
      },
      {
        "name": "Character RefMod",
        "hint": "Identity source; use alone or together with person image",
        "optional": true
      },
      {
        "name": "Voice reference",
        "hint": "Optional timbre reference when generating new dialogue",
        "optional": true
      }
    ],
    "tips": [
      "H3 Ref2VA swap uses the Singularity checkpoint and Pika 6-step LoRA, compressing reference video to :0.23mp and person image to :0.92mp.",
      "The swap template outputs concise Chinese or English prompts based on template language; switching language updates unedited template prompts immediately, while manual edits are kept.",
      "Identity replacement covers face, hair, body shape, full outfit, and accessories from the image or RefMod, while motion, camera, and scene come from the reference video.",
      "With only a head or half-body reference, add a full-body photo or full-body RefMod; otherwise the model lacks hip, leg, and shoe references and body shape tends to follow the source video.",
      "Do not write (S1) or <d> when keeping reference audio; use dialogue tags only when generating new lines.",
      "Face, hair, body, and full outfit are already bound to the person image / RefMod in the prompt — avoid extra appearance descriptions that may conflict with the reference.",
      "For full body and outfit replacement use a full-body or knee-length reference; head/half-body crops often retain source clothing and body proportions."
    ]
  },
  "reference": {
    "summary": "Use images, videos, and audio respectively as subject, motion, style, or sound references to generate a brand-new video.",
    "steps": [
      {
        "title": "Assign a role to each asset",
        "detail": "For example: a person image defines identity and outfit, a dance video defines motion and camera, and an audio clip defines rhythm or timbre. Fewer, clearer roles give steadier results."
      },
      {
        "title": "Upload in a fixed order",
        "detail": "Images are numbered <Picture 1..N>, videos <Video 1..N>, audio <Audio 1..N>. Arrange the order before writing the prompt."
      },
      {
        "title": "Choose a scene template",
        "detail": "Use Subject/Style Reference for a single image, Motion Transfer for image + video, Voice Reference for image + audio, and Multi-asset Fusion when all three are used."
      },
      {
        "title": "Write clear retention verbs",
        "detail": "In retention_analysis, use fully_preserved, partially_preserved, attribute_transfer, weak_reference, etc. to state exactly what each asset contributes."
      },
      {
        "title": "Verify weights with short clips first",
        "detail": "Confirm identity, motion, and sound with 73–124 frames before adding assets or length. Multiple videos or audio clips auto-switch to generated audio."
      }
    ],
    "materials": [
      {
        "name": "Person or subject image",
        "hint": "Identity, outfit, material, or style",
        "optional": false
      },
      {
        "name": "Motion / camera video",
        "hint": "Motion transfer or camera reference",
        "optional": true
      },
      {
        "name": "Separate audio clip",
        "hint": "Timbre, dialogue pacing, or music mood",
        "optional": true
      }
    ],
    "tips": [
      "Reference-to-video is not character swap. To replace an actor in an existing video, use Video Swap.",
      "Mute reference videos where possible; otherwise their original sound claims <Audio 1> first and shifts later uploaded audio indices."
    ]
  },
  "storyboard": {
    "summary": "Break a story into shots, each with its own prompt, duration, seed, and RefMod, then render consecutively and stitch them together.",
    "steps": [
      {
        "title": "Set total duration and shot count",
        "detail": "10–15s usually takes 3 shots; 20–30s takes 4–6 shots. Give each shot one action or emotional beat rather than an entire scene."
      },
      {
        "title": "Pick a storyboard template",
        "detail": "Narrative short drama, two-person dialogue, product ads, and action sequences have different pacing. Templates can be edited shot by shot."
      },
      {
        "title": "Write prompt and duration per shot",
        "detail": "Shot 1 establishes the setting, shot 2 advances action or dialogue, and the final shot resolves. 3s ≈ 73 frames, 5s ≈ 124 frames, 8s ≈ 192 frames."
      },
      {
        "title": "Handle character continuity",
        "detail": "Reuse the same RefMod for recurring characters. Enable chain when the next shot continues from the previous tail; disable it on scene or camera cuts."
      },
      {
        "title": "Check editing rhythm at low resolution",
        "detail": "Verify motion completeness and dialogue timing per shot before raising resolution or upscaling. Do not start with a very long single shot."
      }
    ],
    "materials": [
      {
        "name": "Character RefMod",
        "hint": "Strongly recommended to keep the same person across shots",
        "optional": true
      },
      {
        "name": "Character / scene reference images",
        "hint": "Can be attached per shot in the storyboard",
        "optional": true
      },
      {
        "name": "Dialogue text",
        "hint": "Budget lines at 2–3 words per second",
        "optional": true
      }
    ],
    "tips": [
      "Storyboard shots are hard cuts, not seamless continuation. Use Video Extend for continuous long motion.",
      "Max duration per shot is still VRAM-limited; prefer 3–5s shots on an 8 GB GPU."
    ]
  },
  "extend": {
    "summary": "Continue generating from the end of an existing video, keeping character, outfit, space, lighting, and sound continuous.",
    "steps": [
      {
        "title": "Choose a clean source clip",
        "detail": "Pick a clip with stable end motion and no hard cut or heavy motion blur. Trimming the last 3–8 seconds is a more reliable continuation source."
      },
      {
        "title": "Upload the video and set anchoring",
        "detail": "Defaults to a 39-frame anchor and 124-frame output. Reduce anchor frames for very short tails; increase output frames for a longer next segment."
      },
      {
        "title": "Write only what happens next",
        "detail": "Continue directly from the motion at the end of the previous clip. Re-describing old actions tends to freeze or reverse motion."
      },
      {
        "title": "Check audio and chaining options",
        "detail": "Turn off 'do not reuse audio' to keep the previous sound, or choose auto audio to continue from it. Enable soft guidance when combining with canvas editing."
      }
    ],
    "materials": [
      {
        "name": "Previous video clip",
        "hint": "MP4 / MOV / WEBM / MKV",
        "optional": false
      },
      {
        "name": "Ending motion note",
        "hint": "Describe what action or dialogue the next segment should pick up",
        "optional": true
      }
    ],
    "tips": [
      "Storyboard and video extend cannot be used together; create a new shot for a scene or camera change instead of extending.",
      "Extend in stages rather than generating 30s at once and repeatedly chaining tails; keep each segment's ending stable first."
    ]
  },
  "image": {
    "summary": "Generate a single image, or compose from person, outfit, and scene references. Suited to face swap, outfit swap, posters, and product images.",
    "steps": [
      {
        "title": "Define the image task",
        "detail": "Pure text-to-image uses no images; outfit swap uses person + outfit images; face swap uses person + scene images; image edit uses one source image. Single-purpose roles are more stable."
      },
      {
        "title": "Order as subject → outfit → scene",
        "detail": "Image 1 is usually the person or product, image 2 the outfit or replacement element, and image 3 the background. Order maps to <Picture 1/2/3>; declare each explicitly in the prompt."
      },
      {
        "title": "Choose an image prompt template",
        "detail": "Use H3 text-to-image, outfit swap, face swap, image edit, or product multi-reference templates. Describe the final frame rather than just 'help me edit this'."
      },
      {
        "title": "Test composition at 2 MP first",
        "detail": "Images default to 4 MP. Switch to 2 MP for a fast check of face, hands, and clothing structure, then move to 4/6/8 MP. Avoid jumping straight to 16 MP on an 8 GB GPU."
      },
      {
        "title": "Check identity and outfit details",
        "detail": "Image face/outfit swap here is full-reference regeneration, not pixel-locked face swapping. Check face shape, fingers, collars, shoes, and accessories."
      }
    ],
    "materials": [
      {
        "name": "Person / subject image",
        "hint": "Used for face swap, outfit swap, or multi-reference",
        "optional": true
      },
      {
        "name": "Outfit or product image",
        "hint": "Provides full design, material, and color",
        "optional": true
      },
      {
        "name": "Scene / lighting reference",
        "hint": "Controls background, framing, and mood",
        "optional": true
      }
    ],
    "tips": [
      "H3-Image uses the checkpoint's built-in 6-step PDD schedule by default; changing steps in sampling settings overrides the built-in schedule.",
      "Keep subtitles, stickers, or large occlusions off faces; generate several candidates per commercial batch."
    ]
  },
  "upscale": {
    "summary": "Upscale existing images or videos directly without loading a main checkpoint. Videos keep their original FPS and audio track.",
    "steps": [
      {
        "title": "Prepare the output to upscale",
        "detail": "Common image formats and MP4/MOV/WEBM/MKV are supported. Download the original from the Library instead of a re-compressed messenger copy."
      },
      {
        "title": "On 8 GB VRAM choose RelayVSR x2",
        "detail": "RelayVSR is fast and light on VRAM, suiting video and batch images. SeedVR2 3B emphasizes skin and fabric detail, better for images or short clips."
      },
      {
        "title": "Test on a short clip first",
        "detail": "Cut a 3–5s video clip to check faces and motion before upscaling the full video. Do not pick SeedVR2 7B on an 8 GB GPU."
      },
      {
        "title": "Confirm output format",
        "detail": "Video outputs MP4 with original FPS and audio; images keep their source format. Upscaling can enhance texture, not recover detail that never existed."
      }
    ],
    "materials": [
      {
        "name": "Source image or video",
        "hint": "Upload in the source file area on Step 2's upscale model page",
        "optional": false
      }
    ],
    "tips": [
      "Finish editing and color grading before upscaling to avoid repeated transcoding afterwards.",
      "Good-quality sources are fine at x2; prefer RelayVSR for older or low-res videos to avoid over-sharpening."
    ]
  }
};
