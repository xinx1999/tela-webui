// Generated from webui/shared/model_recipes.json by scripts/sync-model-recipes.mjs.
// Do not edit directly: edit the JSON and re-run `node scripts/sync-model-recipes.mjs`.
export const MODEL_RECIPES = {
  "quick_steps": [
    4,
    6,
    8
  ],
  "quick_steps_fallback": 6,
  "defaults": {
    "image_steps": 6,
    "ideogram_steps": 12,
    "ref2va_swap_steps": 6,
    "ideogram_sampler": "euler"
  },
  "quant": {
    "int4": "dit=w4a8",
    "int8": "dit=int8"
  },
  "lora_modifier": {
    "int4": "branch",
    "int8": "fold"
  },
  "swap_lora_file": "pika_h3_flex_ref2va_v1_bf16.safetensors",
  "recipes": {
    "quick_4": {
      "label": "极速",
      "sampler": "euler",
      "cfg": 1,
      "shift": "12/3",
      "knots": ""
    },
    "quick_6": {
      "label": "均衡",
      "sampler": "lcm",
      "cfg": 1,
      "shift": "",
      "knots": "1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0"
    },
    "fl2va_8": {
      "label": "LightX2V",
      "sampler": "euler",
      "cfg": 1,
      "shift": "6/3",
      "knots": ""
    },
    "ref2va_8": {
      "label": "实验性·无官方配方",
      "sampler": "euler",
      "cfg": 1,
      "shift": "6/3",
      "knots": ""
    },
    "image": {
      "label": "PDD 默认",
      "sampler": "euler",
      "cfg": 1,
      "shift": "",
      "knots": ""
    },
    "ideogram": {
      "label": "Ideogram 12步",
      "sampler": "euler",
      "cfg": 1,
      "shift": "",
      "knots": ""
    },
    "anyflow2": {
      "label": "AnyFlow2 4步",
      "sampler": "euler",
      "cfg": 1,
      "shift": "12/3",
      "knots": ""
    },
    "int4_branch": {
      "label": "INT4 4步·branch",
      "sampler": "euler",
      "cfg": 1,
      "shift": "12/3",
      "knots": ""
    },
    "ref2va_swap": {
      "label": "H3 参考换人",
      "sampler": "lcm",
      "cfg": 1,
      "shift": "12/3",
      "knots": "1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0"
    }
  },
  "patterns": {
    "universal_int8_video": "singularity.*ref2va.*int8",
    "checkpoints": {
      "int8": {
        "ref2va": [
          "ref2va.*pruned.*int8",
          "singularity.*ref2va.*int8",
          "minimax_h3_ref2va.*int8"
        ],
        "fl2va": [
          "fl2va.*pruned.*int8",
          "minimax_h3_fl2va.*int8"
        ],
        "t2va": [
          "fl2va.*pruned.*int8",
          "minimax_h3_fl2va.*int8"
        ],
        "image": [
          "h3[-_]image.*int8",
          "minimax_h3_image.*int8"
        ]
      },
      "int4": {
        "ref2va": [
          "^minimax-h3-ref2va-int4"
        ],
        "fl2va": [
          "^minimax-h3-fl2va-int4"
        ],
        "t2va": [
          "^minimax-h3-fl2va-int4"
        ],
        "image": []
      }
    },
    "text_encoder": {
      "int8": [
        "qwen3vl.*int8"
      ],
      "int4": [
        "qwen3vl.*int4"
      ]
    },
    "anyflow2_lora": {
      "ref2va": "anyflow2_h3_ref2va.*4step",
      "t2va": "anyflow2_h3_t2va.*4step"
    },
    "lora": {
      "ref2va": {
        "4": [
          "ref2v.*turbo.*4step",
          "turbo.*4step.*ref2v"
        ],
        "6": [
          "pika.*ref2va",
          "pika.*ref2v"
        ],
        "8": [
          "ref2v.*turbo.*8step",
          "turbo.*8step.*ref2v"
        ]
      },
      "fl2va": {
        "4": [
          "fl2v.*turbo.*4step",
          "turbo.*4step.*fl2v"
        ],
        "6": [
          "pika.*fl2va",
          "pika.*fl2v"
        ],
        "8": [
          "fl2v.*turbo.*8step",
          "turbo.*8step.*fl2v"
        ]
      },
      "image": {}
    },
    "ref2va_swap_lora": [
      "pika.*ref2va",
      "pika.*ref2v"
    ]
  }
};
