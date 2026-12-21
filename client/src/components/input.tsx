
export function Input({ autofocus, value, setValue, className, label, onSubmit, type = 'text' }:
    { autofocus?: boolean, value: string, className?: string, label: string, id?: number, setValue: (v: string) => void, onSubmit?: () => void, type?: React.HTMLInputTypeAttribute }) {
    return (<input
        type={type}
        autoFocus={autofocus}
        aria-label={label}
        value={value}
        onKeyDown={(event) => {
            if (event.key === 'Enter' && onSubmit) {
                onSubmit()
            }
        }}
        onChange={(event) => {
            setValue(event.target.value)
        }}
        className={'bg-secondary w-full py-2 px-4 rounded-xl t-primary ' + (className || '')} />
    )
}
export function Checkbox({ value, setValue, className, label }:
    { value: boolean, className?: string, label: string, id: string, setValue: React.Dispatch<React.SetStateAction<boolean>> }) {
    return (<input type='checkbox'
        aria-label={label}
        checked={value}
        onChange={(event) => {
            setValue(event.target.checked)
        }}
        className={className} />
    )
}
